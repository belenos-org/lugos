# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A managed store's clock gives integer milliseconds (divergence D-20).

A clock that gives a float, such as `time.time() * 1000`, would stamp a time that the store's
cursors cannot write back, so the next page would be refused. The store refuses the write
instead, with `LugosConfigError`, and keeps what it held.
"""

import json

from lugos.core import Clock, LugosConfigError, RunRecord, SerializedRunState, Usage
from lugos.hitl import memory_approval_store, memory_run_store
from lugos.testing import OfflineAsyncTestCase


class FloatClock:
    """A clock that reads a float, as `time.time() * 1000` does.

    Pyright refuses a clock typed to return a float, so the time comes from untyped data, as it
    would from code that pyright does not check.
    """

    def now(self) -> int:
        """Return a fractional time."""
        time: int = json.loads("1.5")
        return time


def run_state(run_id: str) -> SerializedRunState:
    """Return an empty state of `run_id` at step 1."""
    return SerializedRunState(
        run_id=run_id,
        agent="assistant",
        messages=(),
        step=1,
        usage=Usage(input_tokens=0, output_tokens=0),
        pending_tool_calls=(),
        tool_results=(),
        approvals=(),
    )


class ClockTimesTest(OfflineAsyncTestCase):
    """The times a managed memory store stamps."""

    async def test_float_clock_is_refused(self) -> None:
        """Given managed memory run and approval stores whose clock gives a float, when a run is
        written, then LugosConfigError names the integer milliseconds and nothing is listed
        """
        clock: Clock = FloatClock()
        runs = memory_run_store(clock)
        approvals = memory_approval_store(clock)
        state = run_state("a")
        record = RunRecord(run_id="a", state=state, status="ended", version=0, journal=())
        with self.assertRaisesRegex(LugosConfigError, "integer milliseconds"):
            await runs.create(record)
        with self.assertRaisesRegex(LugosConfigError, "integer milliseconds"):
            await approvals.save_run("a", state)
        for store in (runs, approvals):
            self.assertEqual(await store.list({"limit": 10}), {"items": []})
