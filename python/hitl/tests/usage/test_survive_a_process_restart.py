# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/survive-a-process-restart.test.ts
"""Survive a process restart.

Task: keep approvals across process restarts. Nothing lives in memory between the pause, the answer
and the resume: the desk reads everything from its `ApprovalStore`. `MemoryApprovalStore`
serializes to JSON, which stands for your database here. This file restarts after each step, so
the answers and the claim must survive too.
"""

import json
from typing import Literal

from lugos.core import (
    Agent,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    RunStarted,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    MemoryApprovalStore,
    RecordOptions,
    ResumeReady,
    ResumeUnavailable,
    create_approvals,
    memory_approval_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


def restart(store: MemoryApprovalStore) -> MemoryApprovalStore:
    """Return what the next process reads back of what one process wrote to disk.

    Processes that share a live store (a database behind the `ApprovalStore` contract) pass that
    same store to each `create_approvals`; nothing else is shared between desks.
    """
    saved = json.loads(json.dumps(store.to_json()))
    return MemoryApprovalStore.from_json(saved)


def publisher(ran: list[str], ids: str, replies: Literal["before", "after"]) -> Agent:
    """Return the same agent definition, as each process builds it at start-up.

    The scripted model of each process plays only the model calls that process makes: the tool call
    before the pause, the final text after the resume.
    """

    def execute(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
        ran.append("publish")
        return "published"

    publish: Tool[JsonValue] = Tool(
        name="publish",
        description="Publishes the draft.",
        input_schema={"type": "object"},
        effect="external",
        needs_approval=True,
        execute=execute,
    )
    stop = FinishReason(unified="tool-calls" if replies == "before" else "stop")
    turn = (
        [ToolCall(call_id="call-1", name="publish", input="{}"), FinishPart(finish_reason=stop)]
        if replies == "before"
        else [TextDeltaPart(delta="Published."), FinishPart(finish_reason=stop)]
    )
    return define_agent(
        name="publisher",
        model=fake_model([turn]),
        tools=[publish],
        budget=Budget(max_steps=4),
        ids=sequential_ids(ids),
    )


class SurviveAProcessRestartTest(OfflineAsyncTestCase):
    """Survive a process restart."""

    async def test_restart(self) -> None:
        """FR-H3: given a run interrupted in one process, when other processes restored from the
        JSON store answer it, then resume it, then the run resumes with its original runId, the
        approved tool runs once, the run ends with end, and the answer and the claim survive each
        restart
        """
        ran: list[str] = []
        # Process 1: the run pauses and its request is recorded.
        events = [
            event async for event in publisher(ran, "p1-", "before").run("Publish the draft.")
        ]
        first = memory_approval_store()
        await create_approvals(store=first, clock=fixed_clock(1_000)).record(
            events, RecordOptions(assignees=["editor"], ttl_ms=86_400_000)
        )
        run_id = next(event.run_id for event in events if isinstance(event, RunStarted))

        # Process 2: a reviewer answers from the queue.
        second = restart(first)
        reviewer = create_approvals(store=second, clock=fixed_clock(2_000))
        [request] = await reviewer.queue("editor")
        self.assertEqual(request.run_id, run_id)
        await reviewer.answer(request.request_id, AnswerInput(actor="editor", answer=Approved()))

        # Process 3: the answer is still there; the resume claims the run.
        third = restart(second)
        worker = create_approvals(store=third, clock=fixed_clock(3_000))
        answered = await worker.get(request.request_id)
        assert answered is not None
        self.assertEqual((answered.status, answered.answered_by), ("approved", "editor"))
        ready = await worker.resume_options(request.run_id)
        assert isinstance(ready, ResumeReady), ready
        run = publisher(ran, "p3-", "after").run(resume=ready.resume, approvals=ready.approvals)
        resumed = [event async for event in run]
        # The same run goes on: its events carry the runId of process 1, not a new one.
        self.assertEqual(
            resumed[0], RunStarted(run_id=run_id, agent="publisher", model="fake:model")
        )
        result = await run.result
        self.assertEqual((result.stop_reason, result.output), ("end", "Published."))
        self.assertEqual(ran, ["publish"])

        # Process 4: the claim survived too, so a late double click runs nothing.
        fourth = create_approvals(store=restart(third), clock=fixed_clock(4_000))
        self.assertEqual(
            await fourth.resume_options(request.run_id), ResumeUnavailable(reason="claimed")
        )
