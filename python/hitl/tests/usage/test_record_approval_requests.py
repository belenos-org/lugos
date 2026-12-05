# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/record-approval-requests.test.ts
"""Record approval requests.

Task: when a run pauses, store what a reviewer needs to decide: the tool, its input and effect, why
it waits, who may answer and until when. This file shows every field of a record, a pause asked by
a middleware rather than a tool, and what happens when the same events are recorded twice, as a
retried webhook or queue message would do.
"""

from lugos.core import (
    UNSET,
    AgentEvent,
    ApprovalRecord,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    Interrupt,
    Interrupted,
    JsonValue,
    Middleware,
    StepContext,
    StoredRun,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    RecordOptions,
    ResumeReady,
    ResumeUnavailable,
    create_approvals,
    memory_approval_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


def saved(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    """Save the note."""
    return "saved"


SAVE_NOTE: Tool[JsonValue] = Tool(
    name="save_note",
    description="Saves a note in the customer file.",
    input_schema={"type": "object", "properties": {"text": {"type": "string"}}},
    effect="write",
    needs_approval=True,
    execute=saved,
)
"""A tool that changes data and always waits for a human."""

NOTIFY: Tool[JsonValue] = Tool(
    name="notify",
    description="Notifies.",
    input_schema={"type": "object", "properties": {"text": {"type": "string"}}},
    effect="external",
    needs_approval=True,
    execute=saved,
)
"""A tool that only sends a message out, and also waits for a human."""


async def paused_run() -> list[AgentEvent]:
    """Return a run whose model asks for `save_note` and `notify` in one step: it pauses on both."""
    agent = define_agent(
        name="support",
        model=fake_model(
            [
                [
                    ToolCall(call_id="call-1", name="save_note", input='{"text":"Refunded."}'),
                    ToolCall(call_id="call-2", name="notify", input='{"text":"Done."}'),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ]
            ]
        ),
        tools=[SAVE_NOTE, NOTIFY],
        budget=Budget(max_steps=4),
        ids=sequential_ids("sup-"),
    )
    return [event async for event in agent.run("Note the refund and tell the customer.")]


class RecordApprovalRequestsTest(OfflineAsyncTestCase):
    """Record approval requests."""

    async def test_record(self) -> None:
        """FR-H1: given an agent interrupted for approval, when record stores it with assignees and
        a time to live, then each request is pending with createdAt and expiresAt from the clock,
        and the run state is stored once
        """
        store = memory_approval_store()
        desk = create_approvals(store=store, clock=fixed_clock(5_000))
        events = await paused_run()
        interrupts = [event for event in events if isinstance(event, Interrupted)]
        self.assertEqual(len(interrupts), 2)

        writes = await desk.record(events, RecordOptions(assignees=["ana", "bob"], ttl_ms=60_000))
        first, second = (write.record for write in writes)
        self.assertEqual(
            first,
            ApprovalRecord(
                request_id=interrupts[0].request.request_id,
                run_id="sup-1",
                call_id="call-1",
                tool_name="save_note",
                input={"text": "Refunded."},
                effect="write",
                request_reason="save_note needs approval",
                assignees=("ana", "bob"),
                created_at=5_000,
                expires_at=65_000,
                status="pending",
                version=0,
            ),
        )
        self.assertEqual(
            (second.tool_name, second.effect, second.status), ("notify", "external", "pending")
        )
        # The store also holds the state to resume from, written once for the two requests.
        self.assertEqual(
            await store.load_run("sup-1"),
            StoredRun(state=interrupts[0].state, version=1, claimed=False),
        )

    async def test_record_again(self) -> None:
        """given events already recorded, when they are recorded again before and after the run is
        claimed, as a retried webhook would, then each write is a conflict holding the first
        record, the run state is not written again, and the claimed run cannot be resumed twice
        """
        store = memory_approval_store()
        desk = create_approvals(store=store, clock=fixed_clock(5_000))
        events = await paused_run()
        first = await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=60_000))

        again = await desk.record(events, RecordOptions(assignees=["bob"], ttl_ms=1))
        self.assertEqual(
            [(write.kind, write.record) for write in again],
            [("conflict", write.record) for write in first],
        )
        stored = await store.load_run("sup-1")
        self.assertEqual(None if stored is None else stored.version, 1)

        for write in first:
            await desk.answer(write.record.request_id, AnswerInput(actor="ana", answer=Approved()))
        self.assertIsInstance(await desk.resume_options("sup-1"), ResumeReady)
        await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=60_000))
        self.assertEqual(await desk.resume_options("sup-1"), ResumeUnavailable(reason="claimed"))

    async def test_record_a_middleware_pause(self) -> None:
        """given a middleware that pauses the run before a model call, when the pause is recorded,
        then its record has the middleware reason and no tool call, input or effect
        """

        def confirm(_ctx: StepContext) -> Interrupt:
            return Interrupt(reason="Confirm first.")

        agent = define_agent(
            name="support",
            model=fake_model([]),
            middleware=[Middleware(before_model=confirm)],
            budget=Budget(max_steps=4),
            ids=sequential_ids("mw-"),
        )
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(0))
        events = [event async for event in agent.run("Hello.")]
        [write] = await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=60_000))
        self.assertEqual(
            (write.record.request_reason, write.record.status), ("Confirm first.", "pending")
        )
        record = write.record
        self.assertEqual((record.call_id, record.tool_name, record.effect), (None, None, None))
        self.assertIs(record.input, UNSET)
