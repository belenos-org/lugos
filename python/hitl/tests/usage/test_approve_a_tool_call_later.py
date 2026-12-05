# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/approve-a-tool-call-later.test.ts
"""Approve a tool call later.

Task: pause a run before a tool call that needs a human, record its requests, and resume the run
exactly once when every request is answered. This file shows several requests, a run that asks
again, the agent check, giving a claim back, and the types an application writes against.
"""

import asyncio
from collections.abc import Sequence

from lugos.core import (
    Agent,
    AgentEvent,
    ApprovalRecord,
    Approved,
    Budget,
    Denied,
    FinishPart,
    FinishReason,
    Interrupted,
    JsonValue,
    LugosConfigError,
    ModelStreamPart,
    RunFinished,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    ApprovalDesk,
    RecordOptions,
    ResumePending,
    ResumeReadiness,
    ResumeReady,
    ResumeUnavailable,
    create_approvals,
    memory_approval_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

HOUR = 3_600_000


def guarded(name: str, ran: list[str]) -> Tool[JsonValue]:
    """Return a tool that always waits for a human, and remembers each execution."""

    def execute(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
        ran.append(name)
        return f"{name} done"

    return Tool(
        name=name,
        description=f"Runs {name}.",
        input_schema={"type": "object"},
        effect="external",
        needs_approval=True,
        execute=execute,
    )


def calls(*names: str) -> list[ModelStreamPart]:
    """Return a reply that calls the named tools."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=f"call-{index}", name=name, input="{}")
        for index, name in enumerate(names, start=1)
    ]
    return [*parts, FinishPart(finish_reason=FinishReason(unified="tool-calls"))]


def reply(text: str) -> list[ModelStreamPart]:
    """Return a final text reply."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


def interrupts_in(events: Sequence[AgentEvent]) -> list[Interrupted]:
    """Return the run's interrupt events."""
    return [event for event in events if isinstance(event, Interrupted)]


def ops(
    model: list[list[ModelStreamPart]], tools: list[Tool[JsonValue]], prefix: str = "ops-"
) -> Agent:
    """Return the agent `ops`."""
    return define_agent(
        name="ops",
        model=fake_model(model),
        tools=tools,
        budget=Budget(max_steps=4),
        ids=sequential_ids(prefix),
    )


class ApproveAToolCallLaterTest(OfflineAsyncTestCase):
    """Approve a tool call later."""

    async def test_resume_once(self) -> None:
        """FR-H4: given a run interrupted for two tool calls, when one is answered, then both, then
        the resumed run asks again, then resumeOptions lists what is still pending, gives the
        resume options once (a concurrent resumeOptions gets claimed), and waits for the new
        request only
        """
        ran: list[str] = []
        agent = define_agent(
            name="ops",
            model=fake_model(
                [calls("restart_db", "flush_cache"), calls("notify_team"), reply("Done.")]
            ),
            tools=[
                guarded("restart_db", ran),
                guarded("flush_cache", ran),
                guarded("notify_team", ran),
            ],
            budget=Budget(max_steps=6),
            clock=fixed_clock(0),
            ids=sequential_ids("ops-"),
        )
        # The desk's dependencies, and how long requests stay answerable, are the application's.
        desk: ApprovalDesk = create_approvals(
            store=memory_approval_store(), clock=fixed_clock(1_000)
        )
        recording = RecordOptions(assignees=["oncall"], ttl_ms=HOUR)

        events = [event async for event in agent.run("Restart the database, then tell the team.")]
        last = events[-1]
        self.assertEqual(last, RunFinished(stop_reason="interrupted"))
        writes = await desk.record(events, recording)
        self.assertEqual([write.kind for write in writes], ["ok", "ok"])
        restart, flush = (event.request.request_id for event in interrupts_in(events))
        run_id = interrupts_in(events)[0].state.run_id

        # An answer always names the human who gave it.
        approval = AnswerInput(actor="ana", answer=Approved())
        await desk.answer(restart, approval)
        waiting = await desk.resume_options(run_id)
        assert isinstance(waiting, ResumePending)
        self.assertEqual([(r.request_id, r.status) for r in waiting.pending], [(flush, "pending")])

        await desk.answer(flush, approval)
        # Only a ready answer carries the state to resume and the claimed version.
        ready: ResumeReadiness = await desk.resume_options(run_id)
        assert isinstance(ready, ResumeReady), ready
        again = [event async for event in agent.run(resume=ready.resume, approvals=ready.approvals)]
        self.assertEqual(ran, ["restart_db", "flush_cache"])

        await desk.record(again, recording)
        [notify] = (event.request.request_id for event in interrupts_in(again))
        waiting = await desk.resume_options(run_id)
        assert isinstance(waiting, ResumePending)
        self.assertEqual([record.request_id for record in waiting.pending], [notify])

        await desk.answer(notify, approval)
        both = await asyncio.gather(desk.resume_options(run_id), desk.resume_options(run_id))
        self.assertEqual(len([item for item in both if isinstance(item, ResumeReady)]), 1)
        self.assertEqual(
            [item for item in both if not isinstance(item, ResumeReady)],
            [ResumeUnavailable(reason="claimed")],
        )

    async def test_another_agent(self) -> None:
        """given a run recorded by agent "ops", when another agent asks for its resume options, then
        it reads as missing and stays unclaimed, runAgent names "ops", and "ops" still resumes it
        """
        agent = ops([calls("restart_db"), reply("Restarted.")], [guarded("restart_db", [])])
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
        [asked] = interrupts_in([event async for event in agent.run("Restart the database.")])
        await desk.record(asked, RecordOptions(assignees=["oncall"], ttl_ms=HOUR))
        run_id = asked.state.run_id

        # While the request is pending, and after its answer: another agent learns nothing.
        missing = ResumeUnavailable(reason="missing")
        self.assertEqual(await desk.resume_options(run_id, agent="billing"), missing)
        await desk.answer(asked.request.request_id, AnswerInput(actor="ana", answer=Approved()))
        self.assertEqual(await desk.resume_options(run_id, agent="billing"), missing)
        self.assertEqual(await desk.run_agent(run_id), "ops")
        self.assertIsNone(await desk.run_agent("no-such-run"))
        self.assertEqual(await desk.resume_options("no-such-run"), missing)

        ready = await desk.resume_options(run_id, agent="ops")
        assert isinstance(ready, ResumeReady)
        self.assertEqual(dict(ready.approvals), {asked.request.request_id: Approved()})

    async def test_release(self) -> None:
        """given a claimed run whose resume could not start, when the claim is released with its
        version, then the same answers can be claimed again; a release with any other version
        changes nothing
        """
        agent = ops([calls("restart_db")], [guarded("restart_db", [])])
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
        [asked] = interrupts_in([event async for event in agent.run("Restart the database.")])
        await desk.record(asked, RecordOptions(assignees=["oncall"], ttl_ms=HOUR))
        await desk.answer(asked.request.request_id, AnswerInput(actor="ana", answer=Approved()))
        run_id = asked.state.run_id

        claimed = await desk.resume_options(run_id)
        assert isinstance(claimed, ResumeReady)
        # Say agent.run raised here (a missing model key, a full queue): nothing ran.
        await desk.release(run_id, claimed.version + 1)
        self.assertEqual(await desk.resume_options(run_id), ResumeUnavailable(reason="claimed"))

        await desk.release(run_id, claimed.version)
        again = await desk.resume_options(run_id)
        assert isinstance(again, ResumeReady)
        self.assertEqual((again.resume, again.approvals), (claimed.resume, claimed.approvals))
        await desk.release("no-such-run", 1)

    async def test_record_without_or_across_runs(self) -> None:
        """given events without an interrupt, or the interrupts of two runs, when they are recorded,
        then nothing is stored for the first and the second throws LugosConfigError
        """
        store = memory_approval_store()
        desk = create_approvals(store=store, clock=fixed_clock(1_000))

        async def run(prefix: str) -> list[AgentEvent]:
            agent = ops([calls("restart_db")], [guarded("restart_db", [])], prefix)
            return [event async for event in agent.run("Restart the database.")]

        one, two = await run("one-"), await run("two-")
        quiet = [event for event in one if not isinstance(event, Interrupted)]
        recording = RecordOptions(assignees=["oncall"], ttl_ms=HOUR)
        self.assertEqual(await desk.record(quiet, recording), ())
        self.assertEqual(store.to_json(), {"runs": [], "records": []})
        with self.assertRaises(LugosConfigError):
            await desk.record(
                [*interrupts_in(one), *interrupts_in(two)], RecordOptions(assignees=[], ttl_ms=HOUR)
            )

    async def test_unrecorded_or_foreign_records_resume_as_denied(self) -> None:
        """given a run whose second request was never recorded, or whose stored record belongs to
        another run, when the first is approved and the run resumes, then the other resumes as
        denied, never approved, and its tool does not run
        """
        ran: list[str] = []
        agent = ops(
            [calls("restart_db", "flush_cache"), reply("Restarted only.")],
            [guarded("restart_db", ran), guarded("flush_cache", ran)],
        )
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
        restart, flush = interrupts_in([event async for event in agent.run("Restart and flush.")])
        recording = RecordOptions(assignees=["oncall"], ttl_ms=HOUR)

        # Only the first interrupt is recorded: the application lost the second one.
        await desk.record(restart, recording)
        await desk.answer(restart.request.request_id, AnswerInput(actor="ana", answer=Approved()))
        ready = await desk.resume_options(restart.state.run_id)
        assert isinstance(ready, ResumeReady)
        self.assertEqual(ready.approvals[restart.request.request_id], Approved())
        self.assertIsInstance(ready.approvals[flush.request.request_id], Denied)
        await agent.run(resume=ready.resume, approvals=ready.approvals).result
        self.assertEqual(ran, ["restart_db"])

        # A record approved under the same requestId, but for another run or another tool call, as
        # a faulty import could leave it, does not count either: record cannot replace it.
        request_id = flush.request.request_id
        for run_id, call_id in (("another-run", None), (flush.state.run_id, "another-call")):
            other = memory_approval_store()
            await other.put(
                ApprovalRecord(
                    request_id=request_id,
                    run_id=run_id,
                    call_id=call_id,
                    assignees=(),
                    created_at=0,
                    expires_at=HOUR,
                    status="approved",
                    version=1,
                )
            )
            second = create_approvals(store=other, clock=fixed_clock(1_000))
            writes = await second.record([restart, flush], recording)
            self.assertEqual([write.kind for write in writes], ["ok", "conflict"])
            await second.answer(
                restart.request.request_id, AnswerInput(actor="ana", answer=Approved())
            )
            resumed = await second.resume_options(restart.state.run_id)
            assert isinstance(resumed, ResumeReady), run_id
            self.assertIsInstance(resumed.approvals[request_id], Denied)
