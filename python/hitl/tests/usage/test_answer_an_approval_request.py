# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/answer-an-approval-request.test.ts
"""Answer an approval request.

Task: let a reviewer answer an approval request (approve, approve with an edited input, deny with a
reason) and read what the answer returns. This file asserts every outcome a reviewer interface must
handle: ok, the same answer repeated, conflict, expired and missing.
"""

import asyncio
import json
from collections.abc import Sequence

from lugos.core import (
    UNSET,
    Absent,
    Agent,
    AgentEvent,
    Approved,
    Budget,
    Denied,
    FinishPart,
    FinishReason,
    Interrupted,
    JsonValue,
    ModelStreamPart,
    RunStarted,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolResultReported,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    AnswerOutcome,
    RecordOptions,
    ResumeReady,
    create_approvals,
    memory_approval_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


class Clock:
    """A clock the test moves."""

    def __init__(self, now: int) -> None:
        """Start at `now`."""
        self.time = now

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


def transfer_tool(sent: list[JsonValue]) -> Tool[JsonValue]:
    """Return a transfer tool that needs approval and records the input it ran with."""

    def execute(input: JsonValue, _ctx: ToolContext) -> JsonValue:
        sent.append(input)
        return "sent"

    return Tool(
        name="transfer",
        description="Transfers money.",
        input_schema={
            "type": "object",
            "properties": {"to": {"type": "string"}, "amount": {"type": "number"}},
            "required": ["to", "amount"],
        },
        # `write`: the tool changes the application's own data. A tool that acts outside it is
        # `external`. Either can need approval.
        effect="write",
        needs_approval=True,
        execute=execute,
    )


def bank(sent: list[JsonValue], transfers: int) -> Agent:
    """Return an agent whose model asks for one transfer per request, then answers."""
    asks: list[ModelStreamPart] = [
        ToolCall(
            call_id=f"call-{index}",
            name="transfer",
            input=json.dumps({"to": "ACME", "amount": 900}),
        )
        for index in range(1, transfers + 1)
    ]
    return define_agent(
        name="bank",
        model=fake_model(
            [
                [*asks, FinishPart(finish_reason=FinishReason(unified="tool-calls"))],
                [
                    TextDeltaPart(delta="Done."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=[transfer_tool(sent)],
        budget=Budget(max_steps=4),
        ids=sequential_ids("bank-"),
    )


def request_ids_in(events: Sequence[AgentEvent]) -> list[str]:
    """Return the request ids of the run's interrupts."""
    return [event.request.request_id for event in events if isinstance(event, Interrupted)]


def run_id_in(events: Sequence[AgentEvent]) -> str:
    """Return the run id of the run."""
    return next(event.run_id for event in events if isinstance(event, RunStarted))


def approve(actor: str, input: JsonValue | Absent = UNSET) -> AnswerInput:
    """Return an approval by `actor`, with an edited input when given."""
    return AnswerInput(actor=actor, answer=Approved(input=input))


class AnswerAnApprovalRequestTest(OfflineAsyncTestCase):
    """Answer an approval request."""

    async def test_answer(self) -> None:
        """FR-H2: given pending requests, when one is answered, answered again identically,
        answered differently or by another reviewer, and another is answered at its expiresAt,
        then the record holds the actor and the time, the repeat returns the same record, the other
        answers return conflict and the late one expired
        """
        clock = Clock(1_000)
        desk = create_approvals(store=memory_approval_store(), clock=clock)
        events = [event async for event in bank([], 2).run("Pay ACME twice.")]
        await desk.record(events, RecordOptions(assignees=["ana", "bob"], ttl_ms=60_000))
        first, second = request_ids_in(events)

        clock.time = 2_000
        # A reviewer interface reads the kind: only ok, conflict and expired carry a record.
        approved: AnswerOutcome = await desk.answer(first, approve("ana"))
        record = approved.record
        assert record is not None
        self.assertEqual(
            (
                approved.kind,
                record.request_id,
                record.status,
                record.answered_by,
                record.answered_at,
            ),
            ("ok", first, "approved", "ana", 2_000),
        )
        clock.time = 3_000
        self.assertEqual(await desk.answer(first, approve("ana")), approved)
        denied = AnswerInput(actor="bob", answer=Denied(reason="No."))
        self.assertEqual(
            await desk.answer(first, denied), AnswerOutcome(kind="conflict", record=record)
        )
        # The same answer from another reviewer is not a repeat: the first reviewer's stands.
        self.assertEqual(
            await desk.answer(first, approve("bob")), AnswerOutcome(kind="conflict", record=record)
        )

        clock.time = 61_000  # the second request's expiresAt: 1_000 + 60_000
        late = await desk.answer(second, approve("ana"))
        assert late.record is not None
        self.assertEqual(
            (late.kind, late.record.request_id, late.record.status), ("expired", second, "expired")
        )
        read = await desk.get(second)
        self.assertEqual(None if read is None else read.status, "expired")
        self.assertEqual(
            await desk.answer("no-such-request", approve("ana")), AnswerOutcome(kind="missing")
        )

    async def test_edited_input(self) -> None:
        """given a reviewer who approves with an edited input, when the run resumes, then the record
        is edited, the same edit in another key order is a repeat, any other edit is a conflict,
        and the tool runs with the edited input
        """
        sent: list[JsonValue] = []
        agent = bank(sent, 1)
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
        events = [event async for event in agent.run("Pay ACME.")]
        await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=60_000))
        [request_id] = request_ids_in(events)

        edit: JsonValue = {"to": "ACME", "amount": 90}
        edited = await desk.answer(request_id, approve("ana", edit))
        assert edited.record is not None
        self.assertEqual(
            (edited.kind, edited.record.status, edited.record.edited_input), ("ok", "edited", edit)
        )
        reordered: JsonValue = {"amount": 90, "to": "ACME"}
        self.assertEqual(await desk.answer(request_id, approve("ana", reordered)), edited)
        # Any other edit, even one that only adds a field, is a different answer.
        others: list[JsonValue | Absent] = [{"to": "ACME", "amount": 90, "memo": "March"}, UNSET]
        for other in others:
            outcome = await desk.answer(request_id, approve("ana", other))
            assert outcome.record is not None
            self.assertEqual((outcome.kind, outcome.record.edited_input), ("conflict", edit))

        ready = await desk.resume_options(run_id_in(events))
        assert isinstance(ready, ResumeReady)
        await agent.run(resume=ready.resume, approvals=ready.approvals).result
        self.assertEqual(sent, [edit])

    async def test_denials(self) -> None:
        """given one request denied with a reason and one without, when the run resumes, then
        neither tool call runs and the model receives each denial, with the reason when there is
        one
        """
        sent: list[JsonValue] = []
        agent = bank(sent, 2)
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
        events = [event async for event in agent.run("Pay ACME twice.")]
        await desk.record(events, RecordOptions(assignees=["ana"], ttl_ms=60_000))
        first, second = request_ids_in(events)

        await desk.answer(
            first, AnswerInput(actor="ana", answer=Denied(reason="Duplicate invoice."))
        )
        denied = await desk.answer(second, AnswerInput(actor="ana", answer=Denied()))
        assert denied.record is not None
        self.assertEqual(
            (denied.kind, denied.record.status, denied.record.reason), ("ok", "denied", None)
        )

        ready = await desk.resume_options(run_id_in(events))
        assert isinstance(ready, ResumeReady)
        resumed = [
            event async for event in agent.run(resume=ready.resume, approvals=ready.approvals)
        ]
        results = [event.result for event in resumed if isinstance(event, ToolResultReported)]
        self.assertEqual(
            (results[0].kind, results[0].output),
            ("denied", {"code": "denied", "message": "Duplicate invoice."}),
        )
        self.assertEqual(results[1].kind, "denied")
        assert isinstance(results[1].output, dict)
        self.assertEqual(results[1].output.get("code"), "denied")
        self.assertEqual(sent, [])

    async def test_racing_reviewers(self) -> None:
        """given two reviewers who click at the same time, when their answers race, then the same
        answer twice is ok twice and different answers give one ok and one conflict
        """
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
        events = [event async for event in bank([], 2).run("Pay ACME twice.")]
        await desk.record(events, RecordOptions(assignees=["ana", "bob"], ttl_ms=60_000))
        first, second = request_ids_in(events)

        same = await asyncio.gather(
            desk.answer(first, approve("ana")), desk.answer(first, approve("ana"))
        )
        self.assertEqual([outcome.kind for outcome in same], ["ok", "ok"])
        different = await asyncio.gather(
            desk.answer(second, approve("ana")),
            desk.answer(second, AnswerInput(actor="bob", answer=Denied())),
        )
        self.assertEqual([outcome.kind for outcome in different], ["ok", "conflict"])
