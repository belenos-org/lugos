# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/bound-a-model-call-in-time.test.ts
"""Bound a model call in time.

User task: stop waiting for an endpoint that went silent. lugos sets no time limit by default: a
model call waits until its signal fires (ADR 0022, amended on 11 December 2026). Opt in with
`timeout_ms`, the longest wait for the response headers of each attempt, and `idle_timeout_ms`,
the longest gap between two chunks of a streamed reply. Either ends the attempt as a retryable
`ProviderError` with status 0; a silent attempt is retried like a network error. The provider's
`sleep` measures both, so a test drives them without a clock. A deadline for the whole run is the
run's signal: `timeout_signal(ms)`. The TypeScript counterpart is
`packages/provider-http/test/usage/bound-a-model-call-in-time.test.ts`, ported under its titles
(`timeoutMs` is `timeout_ms`, `idleTimeoutMs` `idle_timeout_ms`; the body is closed). Reference:
the package README, "Time limits".
"""

import asyncio
from collections.abc import AsyncIterator

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    ErrorPart,
    FinishPart,
    HttpRequest,
    HttpResponse,
    LugosConfigError,
    ModelPort,
    ModelStreamPart,
    TextDeltaPart,
    define_agent,
    timeout_signal,
)
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.chat import DONE, Answer, choice, event, question, scripted

BASE_URL = "https://inference.example.com/v1"


class Silent:
    """An endpoint that never answers: its send ends only when the request's signal fires."""

    def __init__(self) -> None:
        """Record no signal yet."""
        self.signals: list[AbortSignal] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Wait for the signal, then raise its reason."""
        self.signals.append(signal)
        await signal.wait()
        signal.throw_if_aborted()
        raise AssertionError("unreachable: the signal fired")


class Stalled:
    """An endpoint that sends the headers and one text delta, then goes silent."""

    def __init__(self) -> None:
        """No body closed yet."""
        self.closed = 0

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Answer with a body that stalls after its first chunk."""
        endpoint = self

        class Body:
            def __init__(self) -> None:
                self.sent = False

            def __aiter__(self) -> AsyncIterator[bytes]:
                return self

            async def __anext__(self) -> bytes:
                if not self.sent:
                    self.sent = True
                    return event(choice({"content": "Hel"})).encode()
                await asyncio.Event().wait()
                raise AssertionError("unreachable: nothing more comes")

            async def aclose(self) -> None:
                endpoint.closed += 1

        headers = {"content-type": "text/event-stream"}
        return HttpResponse(status=200, headers=headers, body=Body())


class Instant:
    """A `sleep` that records each wait and ends it at once, as a timer that has run out."""

    def __init__(self) -> None:
        """No wait yet."""
        self.waits: list[float] = []

    async def __call__(self, ms: float, signal: AbortSignal) -> None:
        """Record the wait."""
        self.waits.append(ms)


async def drain(model: ModelPort) -> list[ModelStreamPart]:
    """Return every part of one model call."""
    return [part async for part in model.stream(question("Say hello."), AbortController().signal)]


class BoundAModelCallInTimeTest(OfflineAsyncTestCase):
    """Bound a model call in time."""

    async def test_headers(self) -> None:
        """given timeoutMs and an endpoint that never sends its headers, when a model call runs,
        then each attempt is cut after timeoutMs and retried, and the model call ends with a
        retryable ProviderError of status 0
        """
        endpoint = Silent()
        clock = Instant()
        model = http_provider(
            base_url=BASE_URL,
            transport=endpoint,
            max_retries=1,
            random=lambda: 0,
            sleep=clock,
            timeout_ms=30_000,
        ).chat("m")

        parts = await drain(model)

        # Two attempts, each cut: the wait of 30 s, the backoff of 0.5 s, then 30 s again.
        self.assertEqual(len(endpoint.signals), 2)
        self.assertTrue(all(signal.aborted for signal in endpoint.signals))
        self.assertEqual(clock.waits, [30_000, 500, 30_000])
        self.assertEqual(len(parts), 1)
        part = parts[0]
        assert isinstance(part, ErrorPart)
        self.assertIsInstance(part.error, ProviderError)
        assert isinstance(part.error, ProviderError)
        self.assertEqual(
            (part.error.code, part.error.status, part.error.retryable, str(part.error)),
            ("provider_error", 0, True, "Timed out: no response within 30000 ms"),
        )
        self.assertTrue(part.request_sent)

    async def test_idle(self) -> None:
        """given idleTimeoutMs and a reply that stops after its first chunk, when a model call
        runs, then the text that came is kept, the body is cancelled, and the model call ends with
        a retryable ProviderError of status 0
        """
        endpoint = Stalled()
        clock = Instant()
        model = http_provider(
            base_url=BASE_URL, transport=endpoint, sleep=clock, idle_timeout_ms=10_000
        ).chat("m")

        parts = await drain(model)

        self.assertEqual(parts[0], TextDeltaPart(delta="Hel"))
        self.assertEqual(len(parts), 2)
        part = parts[1]
        assert isinstance(part, ErrorPart)
        assert isinstance(part.error, ProviderError)
        self.assertEqual(
            (part.error.code, part.error.status, part.error.retryable, str(part.error)),
            ("provider_error", 0, True, "Timed out: no data for 10000 ms"),
        )
        self.assertEqual(endpoint.closed, 1)
        self.assertEqual(clock.waits, [10_000, 10_000])

    async def test_in_time(self) -> None:
        """given both limits and an endpoint that answers in time, when a model call runs, then
        the reply is read whole and every wait is ended
        """
        ended: list[AbortSignal] = []

        async def timer(ms: float, signal: AbortSignal) -> None:
            # A timer that only its signal ends: the reply always comes first.
            ended.append(signal)
            await signal.wait()
            signal.throw_if_aborted()

        reply = event(choice({"content": "Hello"})) + event(choice({"content": "."})) + DONE
        model = http_provider(
            base_url=BASE_URL,
            transport=scripted(Answer(body=reply)),
            sleep=timer,
            timeout_ms=30_000,
            idle_timeout_ms=10_000,
        ).chat("m")

        parts = await drain(model)

        texts = [part for part in parts if isinstance(part, TextDeltaPart)]
        self.assertEqual(texts, [TextDeltaPart(delta="Hello"), TextDeltaPart(delta=".")])
        self.assertIsInstance(parts[-1], FinishPart)
        self.assertGreater(len(ended), 1)
        self.assertTrue(all(signal.aborted for signal in ended))

    def test_invalid(self) -> None:
        """given a limit that is not a positive number, when the provider is configured, then it
        throws a configuration error naming the option
        """
        with self.assertRaises(LugosConfigError) as raised:
            http_provider(base_url=BASE_URL, timeout_ms=0)
        self.assertEqual(
            str(raised.exception),
            "httpProvider: timeoutMs must be a positive number of milliseconds",
        )
        with self.assertRaises(LugosConfigError) as raised:
            http_provider(base_url=BASE_URL, idle_timeout_ms=float("nan"))
        self.assertEqual(
            str(raised.exception),
            "httpProvider: idleTimeoutMs must be a positive number of milliseconds",
        )

    async def test_deadline(self) -> None:
        """given a run with a deadline signal, when the endpoint never answers and no limit is
        set, then the run ends with stop reason aborted at the deadline
        """
        agent = define_agent(
            name="assistant",
            model=http_provider(base_url=BASE_URL, transport=Silent()).chat("m"),
            budget=Budget(max_steps=2),
        )

        result = await agent.run("Say hello.", signal=timeout_signal(20)).result

        self.assertEqual(result.stop_reason, "aborted")
