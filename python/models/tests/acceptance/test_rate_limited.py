# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/acceptance/rate-limited.test.ts
"""FR-RES19 (ADR 0015, section 7).

rate_limited waits for the caller's limiter before the port is called, releases its slot exactly
once however the stream ends, and reports usage. Leaving a stream early is `aclose()` in Python,
which `async for` and `break` leave to the caller.
"""

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator, Callable

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    define_agent,
)
from lugos.models import RateLimiter, rate_limited
from lugos.testing import OfflineAsyncTestCase

from ..support.ports import Behaviour, Counting, Unhandled, collect, request, settle

FINISH = FinishPart(
    finish_reason=FinishReason(unified="stop"),
    usage=ReportedUsage(input_tokens=7, output_tokens=3),
)


class Setup:
    """A port and a limiter that write every step, in order, to one log."""

    def __init__(self, behaviour: Behaviour) -> None:
        """Build the port, the limiter and the rate-limited model."""
        self.log: list[str] = []

        def stream(req: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
            self.log.append("port called")
            return behaviour(req, signal)

        async def acquire(_req: ModelRequest, _signal: AbortSignal) -> Callable[[], None]:
            self.log.append("acquire")
            await asyncio.sleep(0)
            self.log.append("acquired")
            return lambda: self.log.append("release")

        def record(usage: ReportedUsage, _req: ModelRequest) -> None:
            self.log.append(f"record {usage.input_tokens}/{usage.output_tokens}")

        self.port = Counting("host:model", stream)
        self.model = rate_limited(self.port, RateLimiter(acquire=acquire, record=record))

    @property
    def releases(self) -> int:
        """How many times release was called."""
        return self.log.count("release")


class RateLimitedTest(OfflineAsyncTestCase):
    """FR-RES19: rateLimited."""

    async def test_order(self) -> None:
        """FR-RES19: given a model call that ends with a finish, when it streams, then acquire
        settles before the port is called, record receives the finish usage before the finish is
        yielded, and release is called once
        """

        async def reply(_req: ModelRequest, _signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
            yield TextDeltaPart(delta="Hello")
            yield FINISH

        setup = Setup(reply)
        async for part in setup.model.stream(request(), AbortController().signal):
            setup.log.append(f"yielded {type(part).__name__}")
        self.assertEqual(
            setup.log,
            [
                "acquire",
                "acquired",
                "port called",
                "yielded TextDeltaPart",
                "record 7/3",
                "yielded FinishPart",
                "release",
            ],
        )
        self.assertEqual(setup.model.id, "host:model")

    async def test_release_once(self) -> None:
        """FR-RES19: given model calls that end with an error part, a throw, an abort and an early
        break, when each streams, then release is called exactly once in each
        """

        async def error_part(
            _req: ModelRequest, _signal: AbortSignal
        ) -> AsyncIterator[ModelStreamPart]:
            yield ErrorPart(error=RuntimeError("overloaded"))

        errored = Setup(error_part)
        await collect(errored.model)
        self.assertEqual(errored.releases, 1)

        failure = ConnectionResetError("connection reset")

        async def throwing(
            _req: ModelRequest, _signal: AbortSignal
        ) -> AsyncIterator[ModelStreamPart]:
            yield TextDeltaPart(delta="Hel")
            raise failure

        thrown = Setup(throwing)
        self.assertIs((await collect(thrown.model))[1], failure)
        self.assertEqual(thrown.releases, 1)

        async def checking(
            _req: ModelRequest, signal: AbortSignal
        ) -> AsyncIterator[ModelStreamPart]:
            yield TextDeltaPart(delta="Hel")
            signal.throw_if_aborted()
            yield FINISH

        controller = AbortController()
        aborted = Setup(checking)
        rejection: BaseException | None = None
        try:
            async for _ in aborted.model.stream(request(), controller.signal):
                controller.abort()
        except Exception as error:
            rejection = error
        self.assertIs(rejection, controller.signal.reason)
        await settle()
        self.assertEqual(aborted.releases, 1)

        async def three(_req: ModelRequest, _signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
            yield TextDeltaPart(delta="Hel")
            yield TextDeltaPart(delta="lo")
            yield FINISH

        broken = Setup(three)
        stream = broken.model.stream(request(), AbortController().signal)
        async for _ in stream:
            break
        assert isinstance(stream, AsyncGenerator)
        await stream.aclose()
        self.assertEqual(broken.releases, 1)

    async def test_abort_event(self) -> None:
        """FR-RES19: given an inner port that never settles, consumed by an agent run whose signal
        is aborted, when it aborts, then release is called once on the abort event, before the
        inner port settles, and the run ends aborted
        """
        called = asyncio.Event()

        class Never:
            """A stream whose first part never comes."""

            def __aiter__(self) -> "Never":
                return self

            async def __anext__(self) -> ModelStreamPart:
                called.set()
                return await asyncio.get_running_loop().create_future()

        setup = Setup(lambda _req, _signal: Never())
        controller = AbortController()
        agent = define_agent(name="support", model=setup.model, budget=Budget(max_steps=1))
        result = agent.run("Hi", signal=controller.signal).result
        await called.wait()
        self.assertEqual(setup.releases, 0)
        controller.abort()
        await settle()
        self.assertEqual(setup.releases, 1)
        self.assertEqual((await result).stop_reason, "aborted")
        self.assertEqual(setup.releases, 1)

    async def test_release_throws(self) -> None:
        """FR-RES19: given a release that throws and an inner port still waiting, when the signal
        aborts, then release is called once, the abort raises nothing and no exception is left
        uncaught
        """
        controller = AbortController()
        released = 0

        async def slow(_req: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
            await asyncio.sleep(0.02)
            signal.throw_if_aborted()
            yield FINISH

        def release() -> None:
            nonlocal released
            released += 1
            raise RuntimeError("the limiter failed")

        async def acquire(_req: ModelRequest, _signal: AbortSignal) -> Callable[[], None]:
            return release

        model = rate_limited(Counting("host:model", slow), RateLimiter(acquire=acquire))
        unhandled = Unhandled()
        try:
            parts = model.stream(request(), controller.signal)
            following = asyncio.ensure_future(anext(parts))
            await asyncio.sleep(0)
            controller.abort(RuntimeError("user left"))
            await settle()
            self.assertEqual(released, 1)
            with self.assertRaises(RuntimeError) as raised:
                await following
            self.assertIs(raised.exception, controller.signal.reason)
            await settle()
        finally:
            unhandled.close()
        self.assertEqual(unhandled.reported, [])
        self.assertEqual(released, 1)

    async def test_acquire_rejects(self) -> None:
        """FR-RES19: given an acquire that rejects with signal.reason, when the model call streams,
        then the stream rejects with it and the port is never called
        """
        controller = AbortController()
        controller.abort(RuntimeError("user left"))

        async def reply(_req: ModelRequest, _signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
            yield FINISH

        async def acquire(_req: ModelRequest, signal: AbortSignal) -> None:
            signal.throw_if_aborted()

        port = Counting("host:model", reply)
        model = rate_limited(port, RateLimiter(acquire=acquire))
        self.assertIs((await collect(model, signal=controller.signal))[1], controller.signal.reason)
        self.assertEqual(port.calls, 0)
