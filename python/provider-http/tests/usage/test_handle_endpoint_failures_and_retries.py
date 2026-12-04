# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/handle-endpoint-failures-and-retries.test.ts
"""Handle endpoint failures and retries.

User task: know what happens when the endpoint fails, and tune the retries. A failed exchange is a
value, an `error` part holding a `ProviderError`, never a raise. Network errors, 408, 409, 429 and
5xx are retried up to `max_retries` times (default 2), after `Retry-After` or an exponential
backoff with jitter. Guide: docs/guides/provider-http.md, "Failure cases".
"""

import sys

from lugos.core import AbortController, AbortSignal, ErrorPart, FinishPart, JsonValue
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase, deny_network

from ..support.cassettes import collect, error_of
from ..support.chat import DONE, INFERENCE_URL, Answer, choice, event, failure, question, scripted

REQUEST = question("Hello?")
REPLY = Answer(body=event(choice({"content": "Hi"}, "stop")) + DONE)


class HandleEndpointFailuresAndRetriesTest(OfflineAsyncTestCase):
    """Handle endpoint failures and retries."""

    async def test_backoff(self) -> None:
        """given a server that keeps answering 503, when a model call runs with maxRetries 2, then
        it makes 3 attempts with an exponential backoff and ends with an error part holding the last
        ProviderError; with maxRetries raised to 6, the backoff doubles from 0.5 s and stops growing
        at 8 s
        """
        endpoint = scripted(failure(503, {"error": {"message": "busy", "code": "busy"}}))
        sleeps: list[float] = []

        async def sleep(ms: float, _signal: AbortSignal) -> None:
            sleeps.append(ms)

        model = http_provider(
            base_url=INFERENCE_URL,
            transport=endpoint,
            max_retries=2,
            random=lambda: 0,  # no jitter: 0.5 s, then doubled
            sleep=sleep,
        ).chat("m")

        parts = await collect(model.stream(REQUEST, AbortController().signal))

        self.assertEqual(len(endpoint.requests), 3)
        self.assertEqual(sleeps, [500, 1_000])
        self.assertEqual(len(parts), 1)
        assert isinstance(parts[0], ErrorPart)
        self.assertIs(parts[0].request_sent, True)
        error = error_of(parts[0])
        assert isinstance(error, ProviderError)
        self.assertEqual(
            (error.code, error.status, error.provider_code, error.message, error.retryable),
            ("provider_error", 503, "busy", "busy", True),
        )

        # max_retries raised to 6: the backoff stops growing at 8 s.
        down = scripted(failure(503, {"error": {"message": "busy"}}))
        waits: list[float] = []

        async def wait(ms: float, _signal: AbortSignal) -> None:
            waits.append(ms)

        patient = http_provider(
            base_url=INFERENCE_URL, transport=down, max_retries=6, random=lambda: 0, sleep=wait
        ).chat("m")

        await collect(patient.stream(REQUEST, AbortController().signal))

        self.assertEqual(len(down.requests), 7)
        self.assertEqual(waits, [500, 1_000, 2_000, 4_000, 8_000, 8_000])

    async def test_retry_after(self) -> None:
        """given a 429 with Retry-After then a 200, and each other Retry-After form, when the model
        call is retried, then it waits what the server asked through the injected sleep and streams
        the reply; seconds up to 60 are honoured, and a date or a longer wait falls back to the
        backoff, less up to 25 % of jitter
        """
        limited: JsonValue = {"error": {"message": "slow down", "code": "rate_limit"}}
        endpoint = scripted(failure(429, limited, {"retry-after": "2"}), REPLY)
        sleeps: list[float] = []

        async def sleep(ms: float, _signal: AbortSignal) -> None:
            sleeps.append(ms)

        # A test or a scheduler can take over the wait; by default it is a timer.
        model = http_provider(base_url=INFERENCE_URL, transport=endpoint, sleep=sleep).chat("m")

        parts = await collect(model.stream(REQUEST, AbortController().signal))

        self.assertEqual(len(endpoint.requests), 2)
        self.assertEqual(sleeps, [2_000])
        last = parts[-1]
        assert isinstance(last, FinishPart)
        self.assertEqual(last.finish_reason.unified, "stop")

        # The other forms of Retry-After, after a 503.
        waits: list[float] = []

        async def wait(ms: float, _signal: AbortSignal) -> None:
            waits.append(round(ms))

        for retry_after, random in (
            ("0.5", 0.9),
            ("Wed, 21 Oct 2026 07:28:00 GMT", 0.0),
            ("3600", 0.0),
            (None, 1 - sys.float_info.epsilon),
        ):
            headers = {} if retry_after is None else {"retry-after": retry_after}
            each = scripted(failure(503, "busy", headers), REPLY)
            await collect(
                http_provider(
                    base_url=INFERENCE_URL,
                    transport=each,
                    random=lambda random=random: random,
                    sleep=wait,
                )
                .chat("m")
                .stream(REQUEST, AbortController().signal)
            )
        self.assertEqual(waits, [500, 500, 500, 375])

    async def test_retryable_statuses(self) -> None:
        """given each failing status, when a model call runs with maxRetries 1, then only 408, 409,
        429 and 5xx are retried, and the error says whether it was worth retrying
        """
        seen: list[tuple[int, int, bool]] = []

        async def sleep(_ms: float, _signal: AbortSignal) -> None:
            pass

        for status in (400, 401, 404, 408, 409, 422, 429, 500, 503):
            endpoint = scripted(failure(status, {"error": {"message": "no"}}))
            [part] = await collect(
                http_provider(
                    base_url=INFERENCE_URL, transport=endpoint, max_retries=1, sleep=sleep
                )
                .chat("m")
                .stream(REQUEST, AbortController().signal)
            )
            error = error_of(part)
            retryable = isinstance(error, ProviderError) and error.retryable
            seen.append((status, len(endpoint.requests), retryable))
        self.assertEqual(
            seen,
            [
                (400, 1, False),
                (401, 1, False),
                (404, 1, False),
                (408, 2, True),
                (409, 2, True),
                (422, 1, False),
                (429, 2, True),
                (500, 2, True),
                (503, 2, True),
            ],
        )

    async def test_envelopes(self) -> None:
        """given the legacy error envelope and a body that is not JSON, when the model call fails,
        then the provider code is read from the legacy envelope, and the plain body gives the HTTP
        status as message
        """
        legacy: JsonValue = {
            "object": "error",
            "message": "bad request",
            "type": "BadRequest",
            "code": 400,
        }
        first = await collect(
            http_provider(base_url=INFERENCE_URL, transport=scripted(failure(400, legacy)))
            .chat("m")
            .stream(REQUEST, AbortController().signal)
        )
        error = error_of(first[0])
        assert isinstance(error, ProviderError)
        self.assertEqual(
            (error.status, error.provider_code, error.message, error.retryable),
            (400, "BadRequest", "bad request", False),
        )

        second = await collect(
            http_provider(
                base_url=INFERENCE_URL,
                transport=scripted(failure(502, "<html>Bad gateway</html>")),
                max_retries=0,
            )
            .chat("m")
            .stream(REQUEST, AbortController().signal)
        )
        plain = error_of(second[0])
        assert isinstance(plain, ProviderError)
        self.assertEqual((plain.status, plain.message, plain.retryable), (502, "HTTP 502", True))
        self.assertIsNone(plain.provider_code)

    async def test_network_refused(self) -> None:
        """given no fetch option and a network that refuses every connection, when a model call
        runs, then the global fetch is read at each request, the network error is retried, and the
        error has status 0
        """
        sleeps: list[float] = []

        async def sleep(ms: float, _signal: AbortSignal) -> None:
            sleeps.append(ms)

        # Built before the network goes down: the default transport connects at each request.
        model = http_provider(
            base_url=INFERENCE_URL, max_retries=1, random=lambda: 0, sleep=sleep
        ).chat("m")
        offline = deny_network()
        try:
            parts = await collect(model.stream(REQUEST, AbortController().signal))
            self.assertEqual(
                [(attempt.api, attempt.target) for attempt in offline.attempts],
                [
                    ("create_connection", "inference.example.com:443"),
                    ("create_connection", "inference.example.com:443"),
                ],
            )
        finally:
            offline.restore()

        self.assertEqual(sleeps, [500])
        error = error_of(parts[0])
        assert isinstance(error, ProviderError)
        self.assertEqual((error.status, error.retryable), (0, True))
