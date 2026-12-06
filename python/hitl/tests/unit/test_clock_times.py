# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A managed store's clock, and the approval desk's, give integer milliseconds (divergence D-20).

A clock that gives a float, such as `time.time() * 1000`, would stamp a time that the store's
cursors cannot write back, so the next page would be refused. The store refuses the write
instead, with `LugosConfigError`, and keeps what it held. The approval desk refuses it likewise
before it writes a record's times or a lease's expiry, which are integers.
"""

import json

from lugos.core import (
    AgentEvent,
    Approved,
    Budget,
    Clock,
    FinishPart,
    FinishReason,
    Interrupted,
    JsonValue,
    LugosConfigError,
    RunRecord,
    SaveState,
    SerializedRunState,
    Tool,
    ToolCall,
    ToolContext,
    Usage,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    DurableRuns,
    RecordOptions,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, sequential_ids


class FloatClock:
    """A clock that reads a float, as `time.time() * 1000` does.

    Pyright refuses a clock typed to return a float, so the time comes from untyped data, as it
    would from code that pyright does not check.
    """

    def now(self) -> int:
        """Return a fractional time."""
        time: int = json.loads("1.5")
        return time


class TurningClock:
    """A clock that reads `start` until `turn` is called, then a float."""

    def __init__(self, start: int) -> None:
        """Read `start` first."""
        self._time = start

    def turn(self) -> None:
        """Read a fractional time from now on."""
        self._time = json.loads("2.5")

    def now(self) -> int:
        """Return the current time."""
        return self._time


def saved(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    """Save the note."""
    return "saved"


async def paused_run() -> list[AgentEvent]:
    """Return a run that pauses on one `save_note` request."""
    tool: Tool[JsonValue] = Tool(
        name="save_note",
        description="Saves a note.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=saved,
    )
    agent = define_agent(
        name="support",
        model=fake_model(
            [
                [
                    ToolCall(call_id="call-1", name="save_note", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ]
            ]
        ),
        tools=[tool],
        budget=Budget(max_steps=4),
        ids=sequential_ids("sup-"),
    )
    return [event async for event in agent.run("Note it.")]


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

    async def test_desk_refuses_a_float_clock_before_recording(self) -> None:
        """Given an approval desk whose clock gives a float, when it records a paused run, then
        LugosConfigError names the integer milliseconds and the store holds no request and no run
        """
        store = memory_approval_store()
        clock: Clock = FloatClock()
        desk = create_approvals(store=store, clock=clock)
        events = await paused_run()
        request = next(event for event in events if isinstance(event, Interrupted)).request
        with self.assertRaisesRegex(LugosConfigError, "integer milliseconds"):
            await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=60_000))
        self.assertIsNone(await store.get(request.request_id))
        self.assertIsNone(await store.load_run("sup-1"))

    async def test_desk_refuses_a_float_clock_before_answering(self) -> None:
        """Given a pending request recorded at 1,000, when the desk's clock turns to a float and the
        request is answered, then LugosConfigError names the integer milliseconds and the request
        stays pending, its times unchanged
        """
        clock, store = TurningClock(1_000), memory_approval_store()
        desk = create_approvals(store=store, clock=clock)
        events = await paused_run()
        (write,) = await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=60_000))
        clock.turn()
        with self.assertRaisesRegex(LugosConfigError, "integer milliseconds"):
            await desk.answer(write.record.request_id, AnswerInput(actor="ana", answer=Approved()))
        stored = await store.get(write.record.request_id)
        assert stored is not None
        self.assertEqual(
            (stored.status, stored.created_at, stored.expires_at), ("pending", 1_000, 61_000)
        )

    async def test_durable_port_refuses_a_float_clock(self) -> None:
        """Given a desk with durable runs whose clock gives a float, when its run port saves the
        created run, then LugosConfigError names the integer milliseconds and the run store holds
        no record with a fractional lease
        """
        runs = memory_run_store()
        clock: Clock = FloatClock()
        desk = create_approvals(
            store=memory_approval_store(),
            clock=clock,
            runs=DurableRuns(store=runs, ids=sequential_ids("lease-"), lease_ms=1_000),
        )
        with self.assertRaisesRegex(LugosConfigError, "integer milliseconds"):
            await desk.durable_run().save(SaveState(point="created", state=run_state("a")))
        self.assertIsNone(await runs.load("a"))
