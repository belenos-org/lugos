# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/run-handle.test.ts
"""The run handle."""

from lugos.core import Budget, LugosError, RunHandle, define_agent
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import FixedClock, ScriptedModel, SequentialIds, collect, text_turn


def new_run() -> RunHandle:
    """Start a run of an agent that answers `ok`."""
    return define_agent(
        name="echo",
        model=ScriptedModel([text_turn(["ok"])]),
        budget=Budget(max_steps=1),
        clock=FixedClock(),
        ids=SequentialIds(),
    ).run("ping")


class RunHandleTest(OfflineAsyncTestCase):
    """The run handle."""

    async def test_result_and_iteration(self) -> None:
        """FR-C3: given a run handle, when only result is awaited, it is iterated twice, or it is
        iterated after result drained it, then result resolves without iteration and the second and
        the late iteration throw
        """
        awaited = new_run()
        result = await awaited.result
        self.assertEqual((result.stop_reason, result.output), ("end", "ok"))

        twice = new_run()
        self.assertEqual(len(await collect(twice)), 5)
        with self.assertRaises(LugosError) as caught:
            await collect(twice)
        self.assertEqual(
            (type(caught.exception).__name__, caught.exception.code), ("LugosError", "run_consumed")
        )
        self.assertEqual((await twice.result).output, "ok")

        late = new_run()
        await late.result
        with self.assertRaises(LugosError) as raised:
            await collect(late)
        self.assertIsInstance(raised.exception, LugosError)
        self.assertEqual(
            (type(raised.exception).__name__, raised.exception.code), ("LugosError", "run_consumed")
        )
