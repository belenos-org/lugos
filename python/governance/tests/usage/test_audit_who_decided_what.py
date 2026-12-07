# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/usage/audit-who-decided-what.test.ts
"""Audit who decided what.

Task: keep an audit trail of who started, approved and resumed a run, by wrapping the agent and the
approval desk, and release a resume that could not be audited.
"""

import json

from lugos.core import (
    Agent,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    Interrupted,
    LugosError,
    ModelStreamPart,
    TextDeltaPart,
    Tool,
    ToolCallPart,
    define_agent,
)
from lugos.governance import (
    AuditEntry,
    AuditOptions,
    audit_entry_to_json,
    audited_agent,
    audited_desk,
)
from lugos.hitl import (
    AnswerInput,
    DurableRuns,
    RecordOptions,
    ResumeReady,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, sequential_ids

REFUND: Tool[object] = Tool(
    name="refund",
    description="Refunds an order.",
    input_schema={"type": "object", "properties": {"order": {"type": "string"}}},
    effect="write",
    needs_approval=True,
    execute=lambda _input, _ctx: "refunded",
)


class Clock:
    """The application's clock, set by the test."""

    def __init__(self) -> None:
        """Start at 1,000."""
        self.time = 1_000

    def now(self) -> int:
        """Return the time set."""
        return self.time


class AuditWhoDecidedWhatTest(OfflineAsyncTestCase):
    """Audit who decided what."""

    async def test_trail(self) -> None:
        """given an audited agent and an audited durable desk, when a run is interrupted, approved
        and resumed, then the trail names who did each step, holds no content, and a refused entry
        stops the resume before it runs
        """
        clock = Clock()
        trail: list[str] = []
        # Your sink: here JSON lines. It is awaited; when it raises, the audited operation fails.
        sink_up = True

        def sink(entry: AuditEntry) -> None:
            if not sink_up:
                raise OSError("audit log unavailable")
            trail.append(json.dumps(audit_entry_to_json(entry)) + "\n")

        leases = DurableRuns(
            store=memory_run_store(clock), ids=sequential_ids("lease-"), lease_ms=60_000
        )
        desk = audited_desk(
            create_approvals(store=memory_approval_store(clock), clock=clock, runs=leases),
            AuditOptions(sink=sink, clock=clock, tenant="acme"),
        )
        call_refund: list[ModelStreamPart] = [
            ToolCallPart(call_id="c1", name="refund", input='{"order":"42"}'),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ]
        answer: list[ModelStreamPart] = [
            TextDeltaPart(delta="Refunded."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ]

        # The process that resumes starts a new model: its first model call follows the approval.
        def agent_for(script: list[list[ModelStreamPart]]) -> Agent:
            return define_agent(
                name="support",
                model=fake_model(script),
                tools=[REFUND],
                budget=Budget(max_steps=4),
                clock=clock,
                ids=sequential_ids("id-"),
            )

        # Build the audited agent per request: `actor` is who starts or resumes the run.
        as_user = audited_agent(
            agent_for([call_refund]),
            AuditOptions(sink=sink, clock=clock, actor="ada", tenant="acme"),
        )
        events = [e async for e in as_user.run("Refund order 42.", durable=desk.durable_run())]
        asked = [event for event in events if isinstance(event, Interrupted)]
        await desk.record(asked, RecordOptions(assignees=["bob"], ttl_ms=3_600_000, asker="ada"))
        request_id, run_id = asked[0].request.request_id, asked[0].state.run_id
        await desk.answer(request_id, AnswerInput(actor="bob", answer=Approved()))

        # A resume whose entries the sink refuses never starts: release the claim and try again.
        sink_up = False
        with self.assertRaises(LugosError) as refused:
            await desk.resume_options(run_id)
        self.assertEqual(refused.exception.code, "audit_failed")
        sink_up = True
        ready = await desk.resume_options(run_id)
        assert isinstance(ready, ResumeReady), "not ready"
        clock.time = 2_000
        as_operator = audited_agent(
            agent_for([answer]), AuditOptions(sink=sink, clock=clock, actor="bob")
        )
        result = await as_operator.run(
            resume=ready.resume, approvals=ready.approvals, durable=ready.durable
        ).result
        self.assertEqual(result.stop_reason, "end")

        entries = [json.loads(line) for line in trail]
        self.assertEqual(
            [[entry["type"], entry.get("actor"), entry.get("outcome")] for entry in entries],
            [
                ["run.started", "ada", None],
                ["approval.raised", "ada", None],
                ["run.ended", "ada", "interrupted"],
                ["approval.requested", "ada", "ok"],
                ["approval.answered", "bob", "approved"],
                ["run.claimed", None, None],
                ["run.started", "bob", None],
                ["approval.applied", "bob", "approved"],
                ["run.ended", "bob", "end"],
            ],
        )
        self.assertTrue(all(entry["runId"] == run_id for entry in entries))
        # No tool input, message or output is in the trail by default; `content="entry"` adds only
        # the free-text reasons.
        self.assertNotIn("42", "".join(trail))
        self.assertNotIn("Refunded", "".join(trail))
