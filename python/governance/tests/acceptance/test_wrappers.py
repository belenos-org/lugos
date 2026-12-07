# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/acceptance/wrappers.test.ts
"""The edges of the audit wrappers and `forget` (ADR 0017, sections 4 and 6): the pure entry fold,
a consumer that breaks out or reads only `result`, pass-through methods, non-durable desks, sinks
that raise a non-error, and `forget` over more than one page.
"""

import json

from lugos.core import (
    UNSET,
    ApprovalRecord,
    ApprovalUpdate,
    Approved,
    AssistantMessage,
    Budget,
    ConversationExchange,
    Denied,
    FinishPart,
    FinishReason,
    Guide,
    Lease,
    LugosConfigError,
    LugosError,
    Middleware,
    ModelStreamPart,
    Proceed,
    RunRecord,
    RunStarted,
    RunWrite,
    SerializedRunState,
    StepContext,
    ToolCallPart,
    define_agent,
    run_state_from_json,
)
from lugos.governance import (
    AuditEntry,
    AuditOptions,
    ForgetStores,
    audited,
    audited_agent,
    audited_desk,
    forget,
    scoped,
)
from lugos.hitl import (
    AnswerInput,
    RecordOptions,
    ResumeReady,
    ask_tool,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import (
    OfflineAsyncTestCase,
    fake_model,
    fixed_clock,
    memory_conversation_store,
    sequential_ids,
)

from ..support.runs import (
    DAY,
    MovableClock,
    call_turn,
    collect,
    interrupts_in,
    scripted,
    text_turn,
    write_tool,
)


def state(run_id: str) -> SerializedRunState:
    """Return a run state holding two approval requests, q1 on `send` and q2 a question."""
    return run_state_from_json(
        {
            "version": 1,
            "runId": run_id,
            "agent": "assistant",
            "messages": [],
            "step": 1,
            "usage": {"inputTokens": 0, "outputTokens": 0},
            "pendingToolCalls": [],
            "toolResults": [],
            "approvals": [
                {
                    "requestId": "q1",
                    "reason": "send needs approval",
                    "call": {"callId": "c1", "name": "send", "input": "{}"},
                    "effect": "write",
                },
                {"requestId": "q2", "reason": "ask needs an answer"},
            ],
        }
    )


def _ask_turn() -> list[ModelStreamPart]:
    form = {"type": "object", "properties": {"pick": {"type": "string"}}}
    arguments = json.dumps({"message": "Which?", "requestedSchema": form})
    return [
        ToolCallPart(call_id="call-ask", name="ask", input=arguments),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


def _record() -> ApprovalRecord:
    return ApprovalRecord(
        request_id="q1",
        run_id="r1",
        assignees=("ana",),
        created_at=0,
        expires_at=DAY,
        status="pending",
        version=0,
    )


class EntryFoldTest(OfflineAsyncTestCase):
    """The audit entry fold."""

    async def test_reasons(self) -> None:
        """given a hook that guides once and a run resumed with a declined elicitation, a reason
        and an answer key naming no request, when they are audited with content, then guide keeps
        its feedback as the reason, the declined request is denied with code decline and its
        reason, and the extra key gives nothing
        """
        entries: list[AuditEntry] = []
        audit = AuditOptions(sink=entries.append, clock=fixed_clock(0), content="entry")
        guided = False

        def after_model(_ctx: StepContext, _message: AssistantMessage) -> Guide | Proceed:
            nonlocal guided
            if guided:
                return Proceed()
            guided = True
            return Guide(feedback="shorter")

        agent = audited_agent(
            define_agent(
                name="assistant",
                model=fake_model([_ask_turn(), _ask_turn()]),
                tools=[ask_tool()],
                middleware=[Middleware(after_model=after_model)],
                budget=Budget(max_steps=4),
                clock=fixed_clock(0),
                ids=sequential_ids("g-"),
            ),
            audit,
        )
        asked = interrupts_in(await collect(agent.run("Ask me.")))[0]
        decision = next(entry for entry in entries if entry["type"] == "hook.decision")
        self.assertEqual(
            {key: decision.get(key) for key in ("hook", "outcome", "reason")},
            {"hook": "afterModel", "outcome": "guide", "reason": "shorter"},
        )

        entries.clear()
        resumed = audited_agent(
            define_agent(
                name="assistant",
                model=fake_model([text_turn("Fine.")]),
                tools=[ask_tool()],
                budget=Budget(max_steps=4),
                clock=fixed_clock(0),
                ids=sequential_ids("h-"),
            ),
            audit,
        )
        request_id = asked.request.request_id
        await resumed.run(
            resume=asked.state,
            approvals={
                request_id: Denied(action="decline", reason="not now"),
                "other": Approved(),
            },
        ).result
        self.assertEqual(
            [entry for entry in entries if entry["type"] == "approval.applied"],
            [
                {
                    "type": "approval.applied",
                    "at": 0,
                    "run_id": asked.state.run_id,
                    "agent": "assistant",
                    "request_id": request_id,
                    "call_id": "call-ask",
                    "tool_name": "ask",
                    "effect": "read",
                    "outcome": "denied",
                    "code": "decline",
                    "reason": "not now",
                }
            ],
        )


class RunHandleTest(OfflineAsyncTestCase):
    """The audited agent as a run handle."""

    async def test_break(self) -> None:
        """given an audited run, when its consumer breaks out early, then the inner run is aborted
        and every remaining event is still audited; a second iteration throws run_consumed
        """
        entries: list[AuditEntry] = []
        agent = audited_agent(
            scripted([write_tool("send")], [text_turn("Hello.")], MovableClock(0), "a-"),
            AuditOptions(sink=entries.append, clock=fixed_clock(0)),
        )
        handle = agent.run("Hi.")
        events = aiter(handle)
        async for event in events:
            if isinstance(event, RunStarted):
                break
        await events.aclose()
        self.assertEqual(
            [(entry["type"], entry.get("outcome")) for entry in entries],
            [("run.started", None), ("run.ended", "aborted")],
        )
        with self.assertRaisesRegex(LugosError, "already consumed"):
            aiter(handle)
        self.assertEqual((await handle.result).stop_reason, "aborted")

    async def test_result(self) -> None:
        """given an audited run whose consumer reads only result, or reads result after breaking,
        when it ends, then the result is the inner result and every entry is written
        """
        entries: list[AuditEntry] = []
        options = AuditOptions(sink=entries.append, clock=fixed_clock(0))
        agent = audited_agent(scripted([], [text_turn("Hello.")], MovableClock(0), "b-"), options)
        self.assertEqual((await agent.run("Hi.").result).output, "Hello.")
        self.assertEqual([entry["type"] for entry in entries], ["run.started", "run.ended"])

        again = audited_agent(scripted([], [text_turn("Again.")], MovableClock(0), "b2-"), options)
        read = again.run("Again.")
        iterator = aiter(read)
        await anext(iterator)
        result = read.result
        await iterator.aclose()
        self.assertEqual((await result).stop_reason, "end")

    async def test_string_sink(self) -> None:
        """given a sink that throws a string, when a run is audited, then the run ends with
        run.error audit_failed naming it
        """

        # Python raises exceptions only: one that is not a `LugosError` stands for the string.
        def sink(_entry: AuditEntry) -> None:
            raise RuntimeError("disk full")

        agent = audited_agent(
            scripted([], [text_turn("Hello.")], MovableClock(0), "c-"),
            AuditOptions(sink=sink, clock=fixed_clock(0)),
        )
        result = await agent.run("Hi.").result
        assert result.error is not None
        self.assertEqual(result.error.code, "audit_failed")
        self.assertIn("disk full", result.error.message)
        self.assertIs(result.output, UNSET)


class DeskAndStoresTest(OfflineAsyncTestCase):
    """The audited desk and audited stores, beyond deletion."""

    async def test_plain_desk(self) -> None:
        """given an audited non-durable desk, when a run is recorded, read, queued and released,
        then get, queue and runAgent pass through unaudited, release gives run.released, and the
        desk is not durable
        """
        clock = MovableClock(1_000)
        entries: list[AuditEntry] = []
        desk = audited_desk(
            create_approvals(store=memory_approval_store(), clock=clock),
            AuditOptions(sink=entries.append, clock=clock, tenant="A"),
        )
        with self.assertRaises(LugosConfigError):
            desk.durable_run()
        asked = interrupts_in(
            await collect(
                scripted([write_tool("send")], [call_turn(["send"])], clock, "d-").run("Send.")
            )
        )
        await desk.record(asked, RecordOptions(assignees=["ana"], ttl_ms=DAY))
        interrupt = asked[0]
        request_id, run_id = interrupt.request.request_id, interrupt.state.run_id
        entries.clear()
        record = await desk.get(request_id)
        self.assertEqual(None if record is None else record.status, "pending")
        self.assertEqual(len(await desk.queue("ana")), 1)
        self.assertEqual(await desk.run_agent(run_id), "assistant")
        self.assertEqual(entries, [])
        await desk.answer(request_id, AnswerInput(actor="ana", answer=Approved()))
        ready = await desk.resume_options(run_id)
        assert isinstance(ready, ResumeReady), "not ready"
        await desk.release(run_id, ready.version)
        self.assertEqual(
            [(entry["type"], entry.get("tenant")) for entry in entries],
            [("approval.answered", "A"), ("run.claimed", "A"), ("run.released", "A")],
        )

    async def test_pass_through(self) -> None:
        """given audited managed stores, when every method other than delete and prune is called,
        then each returns what the store returns and gives no entry
        """
        entries: list[AuditEntry] = []
        options = AuditOptions(sink=entries.append, clock=fixed_clock(0))
        runs = audited(memory_run_store(fixed_clock(0)), options)
        lease = Lease(owner="o", expires_at=100)
        await runs.create(
            RunRecord(run_id="r1", state=state("r1"), status="interrupted", version=0, journal=())
        )
        acquired = await runs.acquire("r1", 0, lease, 0)
        self.assertEqual(None if acquired is None else acquired[0], "ok")
        self.assertEqual(await runs.write("r1", "o", 1, RunWrite(expires_at=None)), "ok")
        approvals = audited(memory_approval_store(fixed_clock(0)), options)
        await approvals.save_run("r1", state("r1"))
        stored = await approvals.load_run("r1")
        claim = await approvals.claim_run("r1", -1 if stored is None else stored.version)
        self.assertEqual(None if claim is None else claim.kind, "ok")
        self.assertEqual((await approvals.put(_record())).kind, "ok")
        got = await approvals.get("q1")
        self.assertEqual(None if got is None else got.status, "pending")
        answered = await approvals.answer(
            "q1", 0, ApprovalUpdate(status="approved", answered_by="ana")
        )
        self.assertEqual(None if answered is None else answered.kind, "ok")
        self.assertEqual(len(await approvals.for_run("r1")), 1)
        self.assertEqual(await approvals.pending_for(), [])
        page = await approvals.list({"limit": 5})
        self.assertEqual([item["id"] for item in page["items"]], ["r1"])
        conversations = audited(memory_conversation_store(fixed_clock(0)), options)
        exchange = ConversationExchange(run_id="r1", input="Hi", output="Hello")
        await conversations.append("c1", exchange)
        self.assertEqual(len(await conversations.load("c1", 1)), 1)
        self.assertEqual(entries, [])

    async def test_pages(self) -> None:
        """given more than one page of records of a subject in one store and no other store, when
        forget runs, then it pages through every record and deletes them all
        """
        runs = memory_run_store(fixed_clock(0))
        view = scoped(runs, {"labels": {"subject": "u1"}})
        for index in range(1_002):
            run_id = f"r{index}"
            await view.create(
                RunRecord(run_id=run_id, state=state(run_id), status="ended", version=0, journal=())
            )
        forgotten = await forget(ForgetStores(runs=runs), labels={"subject": "u1"})
        self.assertEqual(len(forgotten.runs), 1_002)
        self.assertEqual(forgotten.approvals, [])
        self.assertEqual((await runs.list({"limit": 10}))["items"], [])
