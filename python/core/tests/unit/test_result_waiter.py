# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Python idiom of a run: a waiter of `result` given up by a timeout aborts the run.

The run keeps its result (finding SDK-08 of the 11 December review).
"""

import asyncio
from collections.abc import AsyncIterator

from lugos.core import (
    AbortSignal,
    Budget,
    ModelRequest,
    ModelStreamPart,
    RunHandle,
    TextDeltaPart,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase

from ..support.scripted_model import FixedClock, SequentialIds


class StallingModel:
    """Streams one delta, then waits for its signal and raises the signal's reason."""

    id = "test:stalling"

    def __init__(self) -> None:
        """Record every signal."""
        self.signals: list[AbortSignal] = []

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield `Hel`, then wait for the abort."""
        self.signals.append(signal)
        yield TextDeltaPart(delta="Hel")
        await signal.wait()
        signal.throw_if_aborted()


def stalled_run(model: StallingModel) -> RunHandle:
    """Start a run whose model never ends on its own."""
    return define_agent(
        name="a",
        model=model,
        budget=Budget(max_steps=1),
        clock=FixedClock(),
        ids=SequentialIds(),
    ).run("Go")


class ResultWaiterTest(OfflineAsyncTestCase):
    """A waiter of `result` given up by a timeout."""

    async def test_wait_for_timeout_aborts_and_keeps_the_result(self) -> None:
        """Given a stalled run, when `asyncio.wait_for` around `result` times out, then the
        model's signal fires and a later await gives the aborted result with its usage
        """
        model = StallingModel()
        run = stalled_run(model)
        with self.assertRaises(TimeoutError):
            await asyncio.wait_for(run.result, 0.05)
        result = await asyncio.wait_for(run.result, 1)
        self.assertTrue(model.signals[0].aborted)
        self.assertEqual(result.stop_reason, "aborted")

    async def test_timeout_block_aborts_and_keeps_the_result(self) -> None:
        """Given a stalled run, when an `asyncio.timeout` block around `result` expires, then
        every later waiter gets the same aborted result
        """
        model = StallingModel()
        run = stalled_run(model)
        with self.assertRaises(TimeoutError):
            async with asyncio.timeout(0.05):
                await run.result
        first, second = await asyncio.wait_for(asyncio.gather(run.result, run.result), 1)
        self.assertTrue(model.signals[0].aborted)
        self.assertEqual(first.stop_reason, "aborted")
        self.assertIs(first, second)

    async def test_waiters_share_one_run(self) -> None:
        """Given two waiters of `result`, when both are given up, then the model was called once
        and a later await gives the aborted result
        """
        model = StallingModel()
        run = stalled_run(model)
        waiters = asyncio.gather(run.result, run.result)
        await asyncio.sleep(0.01)
        self.assertEqual(len(model.signals), 1)
        waiters.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await waiters
        self.assertEqual((await asyncio.wait_for(run.result, 1)).stop_reason, "aborted")

    async def test_a_read_after_the_end_is_settled(self) -> None:
        """Given a run whose result was awaited, when `result` is read again, then the future is
        already settled with the same result
        """
        run = stalled_run(StallingModel())
        with self.assertRaises(TimeoutError):
            await asyncio.wait_for(run.result, 0.05)
        first = await asyncio.wait_for(run.result, 1)
        again = run.result
        self.assertTrue(again.done())
        self.assertIs(again.result(), first)


class ResultAfterTheLoopTest(OfflineTestCase):
    """`result` read once the event loop that ran the run has closed."""

    def test_a_read_after_the_loop_closed(self) -> None:
        """Given a run awaited under `asyncio.run`, when `result` is read after the loop closed,
        then it gives the settled result instead of raising
        """
        run: list[RunHandle] = []

        async def main() -> str | None:
            run.append(stalled_run(StallingModel()))
            with self.assertRaises(TimeoutError):
                await asyncio.wait_for(run[0].result, 0.05)
            return (await run[0].result).stop_reason

        self.assertEqual(asyncio.run(main()), "aborted")
        self.assertEqual(run[0].result.result().stop_reason, "aborted")
