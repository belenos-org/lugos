# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/supply-credentials-at-each-request.test.ts
"""Supply credentials at each request.

User task: give the endpoint its credentials: an application key, a short-lived token, another
header scheme, or none. Credentials are callbacks or static headers the caller supplies, resolved
before every attempt, retries included. A credential that cannot be resolved fails the model call
with `credentials_unavailable`, sends nothing and is not retried.
Guide: the package README, "Authentication".
"""

import asyncio
import json
from collections.abc import Awaitable, Callable, Mapping

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Budget,
    ErrorPart,
    LugosConfigError,
    ModelRequest,
    RunFailed,
    TextPart,
    Usage,
    UserMessage,
    define_agent,
)
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.cassettes import collect
from ..support.credentials import Endpoint

BASE_URL = "https://inference.example.com/v1"
Key = Callable[[AbortSignal], str | Awaitable[str]]
Headers = (
    Mapping[str, str] | Callable[[AbortSignal], Mapping[str, str] | Awaitable[Mapping[str, str]]]
)


def request_with() -> ModelRequest:
    """Return a request with one user message."""
    return ModelRequest(messages=(UserMessage(content=(TextPart(text="Say hello."),)),))


async def no_wait(_ms: float, _signal: AbortSignal) -> None:
    """Return at once instead of waiting before a retry."""


class SupplyCredentialsAtEachRequestTest(OfflineAsyncTestCase):
    """Supply credentials at each request."""

    async def test_fresh_token(self) -> None:
        """given an asynchronous apiKey that returns a fresh token each time, when a model call is
        retried after a 503, then each attempt carries its own token as a bearer token and the
        callback gets the request signal
        """
        tokens = ["token-1", "token-2"]
        signals: list[AbortSignal] = []

        # Your token endpoint, called at each attempt; caching it is up to you.
        async def fresh_token(signal: AbortSignal) -> str:
            signals.append(signal)
            return tokens.pop(0) if tokens else "none"

        endpoint = Endpoint([503, 200])
        signal = AbortController().signal
        model = http_provider(
            base_url=BASE_URL, api_key=fresh_token, transport=endpoint, sleep=no_wait
        ).chat("m")

        await collect(model.stream(request_with(), signal))

        self.assertEqual(
            [sent.headers.get("authorization") for sent in endpoint.sent],
            ["Bearer token-1", "Bearer token-2"],
        )
        self.assertEqual(signals, [signal, signal])

    async def test_merge_order(self) -> None:
        """given credentials on the provider and on a model, when a model call runs, then headers
        merge whatever their case in the order provider apiKey, provider headers, model apiKey,
        model headers, and content-type and accept stay the adapter’s
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)

        async def headers_for(
            api_key: Key | None = None, headers: Headers | None = None
        ) -> Mapping[str, str]:
            endpoint = Endpoint()
            provider = http_provider(
                base_url=BASE_URL,
                api_key=lambda _signal: "application",
                headers={
                    "Authorization": "Token gateway",
                    "X-Tenant": "shop",
                    "accept": "text/html",
                },
                transport=endpoint,
            )
            model = provider.chat("m", api_key=api_key, headers=headers)
            await collect(model.stream(request_with(), AbortController().signal))
            return endpoint.sent[0].headers

        provider_only = await headers_for()
        self.assertEqual(provider_only.get("authorization"), "Token gateway")
        self.assertEqual(provider_only.get("x-tenant"), "shop")
        self.assertEqual(provider_only.get("accept"), "text/event-stream")

        personal = await headers_for(lambda _signal: "personal")
        self.assertEqual(personal.get("authorization"), "Bearer personal")

        async def signed(_signal: AbortSignal) -> Mapping[str, str]:
            return {
                "authorization": "Token signed",
                "x-tenant": "desk",
                "Content-Type": "text/plain",
            }

        overridden = await headers_for(lambda _signal: "personal", signed)
        self.assertEqual(overridden.get("authorization"), "Token signed")
        self.assertEqual(overridden.get("x-tenant"), "desk")
        self.assertEqual(overridden.get("content-type"), "application/json")

    async def test_other_schemes(self) -> None:
        """given an api-key header scheme and a local server with no key, when a model call runs,
        then the first sends its header without Authorization and the second sends no credential
        at all
        """
        scheme = Endpoint()

        async def header_key(_signal: AbortSignal) -> Mapping[str, str]:
            return {"api-key": "header-key"}

        model = http_provider(base_url=BASE_URL, headers=header_key, transport=scheme).chat("m")
        await collect(model.stream(request_with(), AbortController().signal))
        self.assertEqual(scheme.sent[0].headers.get("api-key"), "header-key")
        self.assertNotIn("authorization", scheme.sent[0].headers)

        local = Endpoint()
        model = http_provider(base_url="http://localhost:8080/v1", transport=local).chat("m")
        await collect(model.stream(request_with(), AbortController().signal))
        self.assertNotIn("authorization", local.sent[0].headers)

    async def test_unusable_key(self) -> None:
        """given an apiKey that throws, rejects or returns an empty string, when an agent runs,
        then nothing is sent or retried, the run ends with run.error of code
        credentials_unavailable and no usage is charged
        """

        def throws(_signal: AbortSignal) -> str:
            raise RuntimeError("vault sealed")

        async def rejects(_signal: AbortSignal) -> str:
            raise RuntimeError("token endpoint down")

        unusable: list[Key] = [throws, rejects, lambda _signal: ""]
        for api_key in unusable:
            endpoint = Endpoint()
            sleeps: list[float] = []

            async def sleep(ms: float, _signal: AbortSignal, sleeps: list[float] = sleeps) -> None:
                sleeps.append(ms)

            agent = define_agent(
                name="assistant",
                model=http_provider(
                    base_url=BASE_URL, api_key=api_key, transport=endpoint, sleep=sleep
                ).chat("m"),
                budget=Budget(max_steps=2),
            )
            run = agent.run("Say hello.")
            events: list[AgentEvent] = [event async for event in run]
            result = await run.result

            self.assertEqual(endpoint.sent, [])
            self.assertEqual(sleeps, [])
            last = events[-1]
            assert isinstance(last, RunFailed), last
            self.assertEqual(last.error.code, "credentials_unavailable")
            self.assertEqual(result.usage, Usage(input_tokens=0, output_tokens=0))

        # Streamed directly, the model call yields one error part, marked as never sent.
        model = http_provider(base_url=BASE_URL, api_key=lambda _signal: "").chat("m")
        [part] = await collect(model.stream(request_with(), AbortController().signal))
        assert isinstance(part, ErrorPart)
        self.assertIs(part.request_sent, False)
        error = part.error
        assert isinstance(error, ProviderError)
        self.assertEqual(
            (error.code, error.status, error.retryable), ("credentials_unavailable", 0, False)
        )

    async def test_failing_headers(self) -> None:
        """given a headers callback that fails or returns values that are not headers, when a
        model call runs, then the error message holds no header value and keeps the original error
        as cause
        """

        async def gone(_signal: AbortSignal) -> Mapping[str, str]:
            raise RuntimeError("secret-value is gone")

        failing: list[Callable[[AbortSignal], object]] = [
            lambda _signal: {"x-tenant": "secret-value\nwith a line break"},
            lambda _signal: {"x-tenant": 42},
            gone,
            lambda _signal: "not headers",
        ]
        for index, headers in enumerate(failing):
            with self.subTest(index):
                sent = Endpoint()
                untyped = json.loads("[null]")  # JSON data: not checked against the parameter type
                untyped[0] = headers
                model = http_provider(base_url=BASE_URL, headers=untyped[0], transport=sent).chat(
                    "m"
                )
                parts = await collect(model.stream(request_with(), AbortController().signal))
                part = parts[0]
                self.assertIsInstance(part, ErrorPart)
                assert isinstance(part, ErrorPart)
                error = part.error
                assert isinstance(error, ProviderError), error
                self.assertEqual(error.code, "credentials_unavailable")
                self.assertNotIn("secret-value", str(error))
                self.assertIsInstance(error.__cause__, Exception)
                self.assertEqual(sent.sent, [])

    async def test_key_disappears(self) -> None:
        """given a key that disappears between a 503 and its retry, when the model call runs, then
        it stops at once with credentials_unavailable, marked as sent because the first attempt
        was
        """
        reads: list[None] = []

        def api_key(_signal: AbortSignal) -> str:
            reads.append(None)
            return "first" if len(reads) == 1 else ""

        endpoint = Endpoint([503, 200])
        model = http_provider(
            base_url=BASE_URL, api_key=api_key, transport=endpoint, sleep=no_wait
        ).chat("m")

        parts = await collect(model.stream(request_with(), AbortController().signal))

        self.assertEqual(len(endpoint.sent), 1)
        self.assertEqual(len(parts), 1)
        part = parts[0]
        assert isinstance(part, ErrorPart), part
        self.assertIs(part.request_sent, True)
        assert isinstance(part.error, ProviderError)
        self.assertEqual(
            (part.error.code, part.error.retryable), ("credentials_unavailable", False)
        )

    async def test_abort_while_pending(self) -> None:
        """given an apiKey still pending, when the request signal aborts, then the model call
        rejects with the reason at once and sends nothing
        """
        controller = AbortController()
        reason = RuntimeError("the user left")
        endpoint = Endpoint()
        loop = asyncio.get_running_loop()

        def api_key(_signal: AbortSignal) -> Awaitable[str]:
            loop.call_soon(controller.abort, reason)
            return loop.create_future()  # a token endpoint that never answers

        model = http_provider(base_url=BASE_URL, api_key=api_key, transport=endpoint).chat("m")

        with self.assertRaises(RuntimeError) as raised:
            await collect(model.stream(request_with(), controller.signal))
        self.assertIs(raised.exception, reason)
        self.assertEqual(endpoint.sent, [])

    def test_wrong_types(self) -> None:
        """given credentials of the wrong type, when the provider or a model is built, then it
        throws LugosConfigError before any request
        """
        with self.assertRaises(LugosConfigError):
            http_provider(base_url=BASE_URL, api_key=json.loads('"the-key"'))
        with self.assertRaises(LugosConfigError):
            http_provider(base_url=BASE_URL, headers=json.loads('"x-api-key: k"'))
        provider = http_provider(base_url=BASE_URL)
        with self.assertRaises(LugosConfigError):
            provider.chat("m", api_key=json.loads('"k"'))
        with self.assertRaises(LugosConfigError):
            provider.embedding("e", headers=json.loads("1"))
