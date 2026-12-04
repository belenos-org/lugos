# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/auth.test.ts
"""FR-AU1 to FR-AU5: authentication modes over hand-written cassettes."""

import asyncio
import json
from collections.abc import Awaitable, Callable, Mapping, Sequence

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Approved,
    Budget,
    ErrorPart,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosConfigError,
    ModelPort,
    RunFailed,
    RunHandle,
    Tool,
    Usage,
    UsageReported,
    define_agent,
    event_to_json,
    result_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.provider_http import HttpProvider, ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase, fixed_clock, sequential_ids

from ..support.cassettes import (
    BASE_URL,
    Recording,
    Sent,
    cassettes,
    collect,
    error_of,
    text_of,
    text_request,
)

MODEL_ID = "mistral-small-3.2-24b-instruct-2506"


def signal() -> AbortSignal:
    """Return a signal that never fires."""
    return AbortController().signal


Key = Callable[[AbortSignal], str | Awaitable[str]]
Headers = (
    Mapping[str, str] | Callable[[AbortSignal], Mapping[str, str] | Awaitable[Mapping[str, str]]]
)


class Setup:
    """A provider with a recording sleep and a fixed jitter."""

    def __init__(
        self,
        transport: Recording | None = None,
        *,
        api_key: Key | None = None,
        headers: Headers | None = None,
        max_retries: int = 2,
    ) -> None:
        """Build the provider over `transport` with these options."""
        self.sleeps: list[float] = []

        async def sleep(ms: float, _signal: AbortSignal) -> None:
            self.sleeps.append(ms)

        self.provider: HttpProvider = http_provider(
            base_url=BASE_URL,
            transport=transport,
            api_key=api_key,
            headers=headers,
            max_retries=max_retries,
            sleep=sleep,
            random=lambda: 0.5,
        )


def authorization_of(sent: Sequence[Sent]) -> list[str | None]:
    """Return the authorization header of each request."""
    return [request.authorization for request in sent]


class AuthTest(OfflineAsyncTestCase):
    """Provider authentication."""

    async def test_rotating_key(self) -> None:
        """FR-AU1: given an apiKey returning k1 then k2, and a 503 then a 200, when one model call
        runs, then the two attempts carry Bearer k1 and Bearer k2 and an asynchronous apiKey is
        awaited
        """
        keys = ["k1", "k2"]
        transport = cassettes("auth-retry-503")

        async def api_key(_signal: AbortSignal) -> str:
            await asyncio.sleep(0)
            return keys.pop(0) if keys else "none"

        setup = Setup(transport, api_key=api_key)
        parts = await collect(setup.provider.chat(MODEL_ID).stream(text_request(), signal()))

        self.assertEqual(authorization_of(transport.sent), ["Bearer k1", "Bearer k2"])
        self.assertEqual(len(setup.sleeps), 1)
        self.assertEqual(text_of(parts), "Hello, world.")

    async def test_no_key(self) -> None:
        """FR-AU2: given no apiKey and no authorization header, when a model call runs, then the
        request has no authorization header
        """
        transport = cassettes("chat-text-final-usage")
        http_provider(base_url=BASE_URL, transport=transport)
        setup = Setup(transport, headers={"x-tenant": "t1"})
        parts = await collect(setup.provider.chat(MODEL_ID).stream(text_request(), signal()))

        self.assertEqual(len(transport.sent), 1)
        self.assertNotIn("authorization", transport.sent[0].headers)
        self.assertEqual(transport.sent[0].headers.get("x-tenant"), "t1")
        self.assertEqual(text_of(parts), "Hello, world.")

    async def test_header_schemes(self) -> None:
        """FR-AU3: given headers: async () => ({ 'api-key': 'h' }) and no apiKey, a per-model
        apiKey override, and headers Authorization and content-type set by the caller in
        different cases, when model calls run, then the first carries api-key: h and no
        authorization, the override's key is used for its model only, the later source wins
        case-insensitively and content-type stays the adapter's
        """
        # A per-model key, for its model only; one cassette per model call behind one transport.
        replays = [cassettes("chat-text-final-usage") for _ in range(3)]

        class Each:
            async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
                if not replays:
                    raise RuntimeError("an unexpected model call was sent")
                return await used.pop(0).send(request, signal)

        used = list(replays)
        application = http_provider(
            base_url=BASE_URL, transport=Each(), api_key=lambda _signal: "app"
        )
        plain = application.chat(MODEL_ID)
        overridden = application.chat(MODEL_ID, api_key=lambda _signal: "mine")
        await collect(plain.stream(text_request(), signal()))
        await collect(overridden.stream(text_request(), signal()))
        await collect(plain.stream(text_request(), signal()))
        self.assertEqual(
            authorization_of([sent for replay in replays for sent in replay.sent]),
            ["Bearer app", "Bearer mine", "Bearer app"],
        )

        # Another header scheme, resolved per attempt.
        scheme = cassettes("chat-text-final-usage")

        async def keyed_headers(_signal: AbortSignal) -> Mapping[str, str]:
            return {"api-key": "h"}

        keyed = Setup(scheme, headers=keyed_headers).provider
        await collect(keyed.chat(MODEL_ID).stream(text_request(), signal()))
        self.assertEqual(scheme.sent[0].headers.get("api-key"), "h")
        self.assertNotIn("authorization", scheme.sent[0].headers)

        # Precedence: provider api_key, provider headers, model api_key, model headers.
        def model_key(_signal: AbortSignal) -> str:
            return "model"

        ladder: list[tuple[Key | None, Headers | None, str]] = [
            (None, None, "Token provider"),
            (model_key, None, "Bearer model"),
            (model_key, {"AUTHORIZATION": "Token model"}, "Token model"),
        ]
        for key, model_headers, expected in ladder:
            transport = cassettes("chat-text-final-usage")
            provider = Setup(
                transport,
                api_key=lambda _signal: "provider",
                headers=lambda _signal: {
                    "Authorization": "Token provider",
                    "Content-Type": "text/plain",
                },
            ).provider
            model = provider.chat(MODEL_ID, api_key=key, headers=model_headers)
            await collect(model.stream(text_request(), signal()))
            self.assertEqual(authorization_of(transport.sent), [expected])
            self.assertEqual(transport.sent[0].headers.get("content-type"), "application/json")

    async def test_failing_key(self) -> None:
        """FR-AU4: given an apiKey that throws, rejects or returns an empty string, with
        maxRetries 2, and an abort while an async apiKey is pending, when a run starts, then there
        are 0 fetches and 0 sleeps, the run ends with run.error carrying code
        credentials_unavailable and no usage charged, and the abort ends the run with aborted at
        once
        """

        def throws(_signal: AbortSignal) -> str:
            raise RuntimeError("vault sealed")

        async def rejects(_signal: AbortSignal) -> str:
            raise RuntimeError("token endpoint down")

        failing: list[Key] = [
            throws,
            rejects,
            lambda _signal: "",
        ]
        for api_key in failing:
            transport = cassettes("chat-text-final-usage")
            setup = Setup(transport, api_key=api_key, max_retries=2)
            agent = define_agent(
                name="a",
                model=setup.provider.chat(MODEL_ID),
                budget=Budget(max_steps=2, max_output_tokens=100),
            )
            run = agent.run("Say hello.")
            events: list[AgentEvent] = [event async for event in run]
            result = await run.result

            self.assertEqual(transport.sent, [])
            self.assertEqual(setup.sleeps, [])
            last = events[-1]
            assert isinstance(last, RunFailed), last
            self.assertEqual(last.error.code, "credentials_unavailable")
            self.assertEqual([e for e in events if isinstance(e, UsageReported)], [])
            self.assertEqual(result.usage, Usage(input_tokens=0, output_tokens=0))

        # The provider says so directly: an error part with a non-retryable error, never sent.
        provider = Setup(api_key=lambda _signal: "").provider
        [part] = await collect(provider.chat(MODEL_ID).stream(text_request(), signal()))
        assert isinstance(part, ErrorPart)
        self.assertIs(part.request_sent, False)
        error = error_of(part)
        assert isinstance(error, ProviderError)
        self.assertEqual((error.code, error.retryable), ("credentials_unavailable", False))

        # An abort while the key is being fetched ends the model call and the run at once.
        controller = AbortController()
        reason = RuntimeError("user left")
        seen: list[AbortSignal] = []
        pending = cassettes("chat-text-final-usage")
        loop = asyncio.get_running_loop()

        def waiting_key(given: AbortSignal) -> Awaitable[str]:
            seen.append(given)
            loop.call_soon(controller.abort, reason)
            return loop.create_future()

        waiting = Setup(pending, api_key=waiting_key).provider
        with self.assertRaises(RuntimeError) as raised:
            await collect(waiting.chat(MODEL_ID).stream(text_request(), controller.signal))
        self.assertIs(raised.exception, reason)
        self.assertEqual(seen, [controller.signal])

        stop = AbortController()

        def stopping_key(_signal: AbortSignal) -> Awaitable[str]:
            loop.call_soon(stop.abort)
            return loop.create_future()

        model = Setup(pending, api_key=stopping_key).provider.chat(MODEL_ID)
        agent = define_agent(name="a", model=model, budget=Budget(max_steps=2))
        result = await agent.run("Say hello.", signal=stop.signal).result
        self.assertEqual(result.stop_reason, "aborted")
        self.assertEqual(pending.sent, [])

    async def test_per_run_keys(self) -> None:
        """FR-AU5: given one agent and two concurrent runs with per-run models keyed by two
        sentinels, when both finish and one is interrupted and resumed with a third key, then each
        request carries its own key, no sentinel appears in any event, RunResult or serialized
        state, and a per-run model with another id throws LugosConfigError
        """
        sentinels = ("sentinel-alpha-key", "sentinel-beta-key", "sentinel-gamma-key")
        alpha, beta, gamma = sentinels
        transport = cassettes("auth-per-run")
        provider = Setup(transport, api_key=lambda _signal: "application-key").provider
        send = Tool[JsonValue](
            name="send",
            description="Sends a message.",
            input_schema={"type": "object"},
            effect="external",
            needs_approval=True,
            execute=lambda _input, _ctx: "sent",
        )
        agent = define_agent(
            name="mailer",
            model=provider.chat(MODEL_ID),
            tools=[send],
            budget=Budget(max_steps=3),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )

        def personal(key: str) -> ModelPort:
            return provider.chat(MODEL_ID, api_key=lambda _signal: key)

        plain = agent.run("Say hello.", model=personal(alpha))
        mail = agent.run("Send it.", model=personal(beta))

        async def events_of(run: RunHandle) -> list[AgentEvent]:
            return [event async for event in run]

        plain_events, mail_events = await asyncio.gather(events_of(plain), events_of(mail))
        plain_result, paused = await plain.result, await mail.result
        self.assertEqual((plain_result.stop_reason, plain_result.output), ("end", "Hello, world."))
        assert paused.state is not None, "the run was not interrupted"

        state = run_state_from_json(json.loads(json.dumps(run_state_to_json(paused.state))))
        approvals = {request.request_id: Approved() for request in state.approvals}
        resumed = agent.run(resume=state, approvals=approvals, model=personal(gamma))
        resumed_events: list[AgentEvent] = [event async for event in resumed]
        resumed_result = await resumed.result
        self.assertEqual((resumed_result.stop_reason, resumed_result.output), ("end", "Sent."))

        # Requests told apart by their body: the plain run, the mail run before and after resume.
        def key_of(has: str, has_not: str = "\0") -> list[str | None]:
            return [
                sent.authorization
                for sent in transport.sent
                if has in sent.raw.decode() and has_not not in sent.raw.decode()
            ]

        self.assertEqual(len(transport.sent), 3)
        self.assertEqual(key_of("Say hello."), [f"Bearer {alpha}"])
        self.assertEqual(key_of("Send it.", '"role":"tool"'), [f"Bearer {beta}"])
        self.assertEqual(key_of('"role":"tool"'), [f"Bearer {gamma}"])

        serialized = json.dumps(
            [
                [event_to_json(event) for event in [*plain_events, *mail_events, *resumed_events]],
                result_to_json(plain_result),
                result_to_json(paused),
                result_to_json(resumed_result),
                run_state_to_json(state),
            ]
        )
        for sentinel in sentinels:
            self.assertNotIn(sentinel, serialized)

        other = http_provider(base_url=BASE_URL, api_key=lambda _signal: gamma, name="other")
        with self.assertRaises(LugosConfigError):
            agent.run("Say hello.", model=other.chat(MODEL_ID))
