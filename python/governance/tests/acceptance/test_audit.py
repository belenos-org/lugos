# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/acceptance/audit.test.ts
"""FR-GOV13 to FR-GOV16 (ADR 0017, section 6): the audited agent, the audited desk, the
fail-closed sink and the content of entries.
"""

import asyncio
import json
from collections.abc import AsyncGenerator, Callable, Sequence
from dataclasses import dataclass, field, replace
from typing import Literal, Never

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    ApprovalAnswer,
    Approvals,
    Approved,
    Budget,
    Conversation,
    ConversationExchange,
    DecisionMade,
    Denied,
    Deny,
    ErrorPart,
    FinishPart,
    FinishReason,
    Interrupted,
    LugosError,
    Middleware,
    ModelPort,
    ModelStreamPart,
    Proceed,
    RunFailed,
    RunFinished,
    RunHandle,
    RunInput,
    RunStarted,
    SavePort,
    SerializedRunState,
    StepContext,
    StopEnd,
    Tool,
    ToolCall,
    ToolCallPart,
    ToolResultReported,
    define_agent,
)
from lugos.governance import AuditEntry, AuditOptions, audited, audited_agent, audited_desk
from lugos.hitl import (
    AnswerInput,
    ApprovalDesk,
    DurableRuns,
    MemoryRunStore,
    RecordOptions,
    ResumePending,
    ResumeReady,
    ask_tool,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import (
    OfflineAsyncTestCase,
    fake_model,
    memory_conversation_store,
    sequential_ids,
)

from ..support.runs import (
    DAY,
    MovableClock,
    call_turn,
    collect,
    interrupts_in,
    text_turn,
    write_tool,
)

LEASE_MS = 1_000
AT = 7_000


class _At:
    def now(self) -> int:
        return AT


@dataclass
class Recording:
    """A sink that keeps each entry, or raises `outage` for the entries `refuse` picks."""

    refuse: Callable[[AuditEntry], bool] = lambda _entry: False
    entries: list[AuditEntry] = field(default_factory=list[AuditEntry])
    outage: Exception = field(default_factory=lambda: RuntimeError("sink down"))

    def sink(self, entry: AuditEntry) -> None:
        """Keep the entry, or refuse it."""
        if self.refuse(entry):
            raise self.outage
        self.entries.append(entry)


def _deny_wipe(reason: str) -> Middleware:
    def before_tool(_ctx: StepContext, call: ToolCall) -> Deny | Proceed:
        return Deny(reason=reason) if call.name == "wipe" else Proceed()

    return Middleware(before_tool=before_tool)


def _wipe() -> Tool[object]:
    """Return a tool the hook denies: it needs no approval."""
    return replace(write_tool("wipe"), needs_approval=False)


def agent_of(
    script: Sequence[Sequence[ModelStreamPart]],
    clock: MovableClock,
    prefix: str,
    tools: Sequence[Tool[Never]] | None = None,
    reason: str = "R-hook",
) -> Agent:
    """Return an agent whose `beforeTool` hook denies every call of `wipe`."""
    return define_agent(
        name="assistant",
        model=fake_model(script),
        tools=[write_tool("send"), _wipe()] if tools is None else tools,
        middleware=[_deny_wipe(reason)],
        budget=Budget(max_steps=4),
        clock=clock,
        ids=sequential_ids(prefix),
    )


def desk_world(clock: MovableClock) -> tuple[ApprovalDesk, MemoryRunStore]:
    """Return a durable desk over managed memory stores, and its run store."""
    runs = memory_run_store(clock)
    leases = DurableRuns(store=runs, ids=sequential_ids("lease-"), lease_ms=LEASE_MS)
    return create_approvals(store=memory_approval_store(clock), clock=clock, runs=leases), runs


class FirstPullRecorded:
    """`inner`, recording in `pulls` the number of entries the sink held at its first pull."""

    def __init__(self, inner: Agent, entries: list[AuditEntry], pulls: list[int]) -> None:
        """Wrap `inner`."""
        self._inner = inner
        self._entries = entries
        self._pulls = pulls

    @property
    def name(self) -> str:
        """The inner agent's name."""
        return self._inner.name

    def run(
        self,
        input: RunInput | None = None,
        *,
        context: object = None,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
        resume: SerializedRunState | None = None,
        approvals: Approvals | None = None,
        conversation: Conversation | None = None,
        durable: SavePort | None = None,
    ) -> RunHandle:
        """Run the inner agent, recording its first pull."""
        handle = self._inner.run(
            input,
            context=context,
            signal=signal,
            model=model,
            resume=resume,
            approvals=approvals,
            conversation=conversation,
            durable=durable,
        )

        async def source() -> AsyncGenerator[AgentEvent, None]:
            self._pulls.append(len(self._entries))
            async for event in handle:
                yield event

        return RunHandle(source(), lambda: None)


def _get(entry: AuditEntry, key: str) -> object:
    return dict(entry).get(key)


class AuditTest(OfflineAsyncTestCase):
    """The audited agent and the audited desk."""

    async def test_agent(self) -> None:
        """FR-GOV13: given an audited agent with a write tool needing approval and a beforeTool hook
        denying a second tool, resumed twice through an inner agent that records its first pull,
        and a second agent whose model fails, when they run, then each auditable event gives one
        entry in event order, a resume's run.started and approval.applied come before the first
        pull, and the failed run ends with run.ended error and the error's code
        """
        clock = MovableClock(1_000)
        recording = Recording()
        entries = recording.entries
        audit = AuditOptions(sink=recording.sink, clock=_At(), actor="u0")
        first = audited_agent(agent_of([call_turn(["send", "wipe"])], clock, "a-"), audit)

        events = await collect(first.run("Send it."))

        interrupt = interrupts_in(events)[0]
        run_id, request_id = interrupt.state.run_id, interrupt.request.request_id
        who: AuditEntry = {
            "type": "run.started",
            "at": AT,
            "actor": "u0",
            "agent": "assistant",
            "run_id": run_id,
        }
        ids: AuditEntry = {
            **who,
            "type": "approval.raised",
            "request_id": request_id,
            "call_id": "call-1",
            "tool_name": "send",
            "effect": "write",
        }
        self.assertEqual(
            entries,
            [
                {**who, "type": "run.started", "resumed": False},
                {**who, "type": "hook.decision", "hook": "beforeTool", "outcome": "deny"},
                {**ids, "type": "approval.raised"},
                {**who, "type": "run.ended", "outcome": "interrupted"},
            ],
        )
        order = [
            "hook.decision" if isinstance(event, DecisionMade) else "approval.raised"
            for event in events
            if isinstance(event, DecisionMade | Interrupted)
        ]
        self.assertEqual([entry["type"] for entry in entries[1:3]], order)

        answers: list[tuple[ApprovalAnswer, str]] = [
            (Approved(input={"to": "edited"}), "edited"),
            (Denied(reason="R-7"), "denied"),
        ]
        for index, (answer, outcome) in enumerate(answers):
            entries.clear()
            pulls: list[int] = []
            inner = agent_of([text_turn("Done.")], clock, f"r{index}-")
            resumed = audited_agent(FirstPullRecorded(inner, entries, pulls), audit)
            handle = resumed.run(resume=interrupt.state, approvals={request_id: answer})
            result = await handle.result
            self.assertEqual(result.stop_reason, "end")
            self.assertEqual(pulls, [2])
            self.assertEqual(
                entries[0:2],
                [
                    {**who, "type": "run.started", "resumed": True},
                    {**ids, "type": "approval.applied", "outcome": outcome},
                ],
            )
            self.assertEqual(entries[-1], {**who, "type": "run.ended", "outcome": "end"})
            self.assertEqual(len([e for e in entries if e["type"] == "run.started"]), 1)

        entries.clear()
        broken = ErrorPart(error=LugosError("overloaded", "busy"))
        failing = audited_agent(agent_of([[broken]], clock, "f-"), audit)
        failed = await collect(failing.run("Hi."))
        last = failed[-1]
        assert isinstance(last, RunFailed), "the run did not fail"
        self.assertIsNotNone(last.error.code)
        self.assertEqual(entries[-1]["type"], "run.ended")
        self.assertEqual(_get(entries[-1], "outcome"), "error")
        self.assertEqual(_get(entries[-1], "code"), last.error.code)
        self.assertTrue(all(entry["at"] == AT for entry in entries))

    async def test_desk(self) -> None:
        """FR-GOV14: given an audited durable desk, requests p and q recorded by u0, e past its
        expiry and an elicitation recorded by u1, when they are answered, refused, resumed and
        released, then the sink receives approval.requested, approval.answered for every answer
        refused or not, resume.refused, run.claimed and run.released in call order, and the desk
        returns what the unwrapped desk returns
        """
        recording = Recording()
        entries = recording.entries
        options = AuditOptions(sink=recording.sink, clock=_At())
        audited_results, run_id, desk = await _desk_session(lambda d: audited_desk(d, options))
        plain_results, _, _ = await _desk_session(lambda d: d)

        self.assertEqual(audited_results, plain_results)
        self.assertIsNotNone(desk.durable_run())
        self.assertEqual(
            [(e["type"], _get(e, "outcome"), _get(e, "actor"), _get(e, "code")) for e in entries],
            [
                *[("approval.requested", "ok", actor, None) for actor in ["u0", "u0", "u0", "u1"]],
                *[
                    ("approval.answered", outcome, actor, None)
                    for outcome, actor in [
                        ("approved", "u1"),
                        ("conflict", "u2"),
                        ("expired", "u1"),
                        ("forbidden", "u2"),
                        ("invalid", "u1"),
                        ("missing", "u1"),
                    ]
                ],
                ("resume.refused", None, None, "pending"),
                ("approval.answered", "approved", "u1", None),
                ("approval.answered", "denied", "u1", "decline"),
                ("run.claimed", None, None, None),
                ("run.released", None, None, None),
            ],
        )
        run_ids = [_get(e, "run_id") for e in entries if e["type"].startswith("r")]
        self.assertEqual(run_ids, [run_id, run_id, run_id])

    async def test_fail_closed(self) -> None:
        """FR-GOV15: given sinks that reject on (a) a resume’s approval.applied under a durable
        desk, (b) a durable run’s hook.decision, (c) run.claimed and (d) approval.answered, and
        then a sink that resolves after a delay, when each is audited, then (a) the inner run is
        never pulled and ends audit_failed, (b) the inner run is aborted and drained, (c) and (d)
        reject with audit_failed, the claim released and the answer kept, and no event is yielded
        before its entry is accepted
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        # (a) A resume refused before its first pull: nothing runs, and the claim can be released.
        clock = MovableClock(1_000)
        desk, _ = desk_world(clock)
        executed: list[object] = []
        tools = [write_tool("send", executed), _wipe()]
        asked = interrupts_in(
            await collect(
                agent_of([call_turn(["send"])], clock, "a-", tools).run(
                    "Send.", durable=desk.durable_run()
                )
            )
        )
        await desk.record(asked, RecordOptions(assignees=["ana"], ttl_ms=DAY))
        interrupt = asked[0]
        run_id = interrupt.state.run_id
        approved = AnswerInput(actor="ana", answer=Approved())
        await desk.answer(interrupt.request.request_id, approved)
        ready = await desk.resume_options(run_id)
        assert isinstance(ready, ResumeReady), "not ready"
        a = Recording(lambda entry: entry["type"] == "approval.applied")
        pulls: list[int] = []
        inner = FirstPullRecorded(
            agent_of([text_turn("Done.")], clock, "b-", tools), a.entries, pulls
        )
        handle = audited_agent(inner, AuditOptions(sink=a.sink, clock=clock)).run(
            resume=ready.resume, approvals=ready.approvals, durable=ready.durable
        )
        outer = await collect(handle)
        self.assertEqual(len(outer), 2)
        self.assertEqual(outer[0], RunStarted(run_id=run_id, agent="assistant"))
        assert isinstance(outer[1], RunFailed)
        self.assertEqual(outer[1].error.code, "audit_failed")
        result = await handle.result
        self.assertEqual(None if result.error is None else result.error.code, "audit_failed")
        self.assertEqual(pulls, [])
        self.assertEqual(executed, [])
        await desk.release(run_id, ready.version)
        self.assertIsInstance(await desk.resume_options(run_id), ResumeReady)

        # (b) A hook decision refused during a durable run: the inner run is aborted and drained.
        b, b_runs = desk_world(clock)
        refusing = Recording(lambda entry: entry["type"] == "hook.decision")
        run = audited_agent(
            agent_of([call_turn(["wipe"]), text_turn("Done.")], clock, "c-"),
            AuditOptions(sink=refusing.sink, clock=clock),
        ).run("Wipe.", durable=b.durable_run())
        yielded = await collect(run)
        started = yielded[0]
        assert isinstance(started, RunStarted), "no run.started"
        self.assertFalse(any(isinstance(e, DecisionMade | ToolResultReported) for e in yielded))
        last = yielded[-1]
        assert isinstance(last, RunFailed)
        self.assertEqual(last.error.code, "audit_failed")
        stored = await b_runs.load(started.run_id)
        assert stored is not None and isinstance(stored.end, StopEnd)
        self.assertEqual((stored.status, stored.end.stop_reason), ("ended", "aborted"))

        # (c) and (d): the desk's claim is released, the answer stands.
        c, _ = desk_world(clock)
        second = interrupts_in(
            await collect(
                agent_of([call_turn(["send"])], clock, "d-").run("Send.", durable=c.durable_run())
            )
        )
        request = second[0]
        claim_refused = Recording(lambda entry: entry["type"] == "run.claimed")
        answer_refused = Recording(lambda entry: entry["type"] == "approval.answered")
        claiming = audited_desk(c, AuditOptions(sink=claim_refused.sink, clock=clock))
        answering = audited_desk(c, AuditOptions(sink=answer_refused.sink, clock=clock))
        await claiming.record(second, RecordOptions(assignees=["ana"], ttl_ms=DAY))
        request_id = request.request.request_id
        with self.assertRaises(LugosError) as answer:
            await answering.answer(request_id, approved)
        self.assertEqual(answer.exception.code, "audit_failed")
        self.assertIs(answer.exception.__cause__, answer_refused.outage)
        record = await c.get(request_id)
        assert record is not None
        self.assertEqual((record.status, record.answered_by), ("approved", "ana"))
        with self.assertRaises(LugosError) as claim:
            await claiming.resume_options(request.state.run_id)
        self.assertEqual(claim.exception.code, "audit_failed")
        self.assertIs(claim.exception.__cause__, claim_refused.outage)
        self.assertIsInstance(await c.resume_options(request.state.run_id), ResumeReady)

        # A slow sink: no event is yielded before the sink accepted its entry.
        accepted: list[AuditEntry] = []

        async def slow_sink(entry: AuditEntry) -> None:
            await asyncio.sleep(0.001)
            accepted.append(entry)

        slow = audited_agent(
            agent_of([call_turn(["send", "wipe"])], clock, "e-"),
            AuditOptions(sink=slow_sink, clock=clock),
        )
        auditable = (RunStarted, DecisionMade, Interrupted, RunFinished, RunFailed)
        seen = 0
        async for event in slow.run("Send it."):
            if isinstance(event, auditable):
                seen += 1
            self.assertEqual(len(accepted), seen)
        self.assertEqual(seen, 4)

    async def test_content(self) -> None:
        """FR-GOV16: given a scripted run and desk session giving every entry type, with canaries in
        the input, tool inputs, an edited input, an elicitation and its answer, the reasons and the
        output, when the entries are collected, then each is JSON-safe with strings, numbers and
        booleans only, none holds a canary by default, and with content entry exactly the reasons
        appear, in reason
        """
        quiet = await _full_session("none")
        self.assertEqual(
            {entry["type"] for entry in quiet},
            {
                "run.started",
                "approval.applied",
                "hook.decision",
                "approval.raised",
                "run.ended",
                "approval.requested",
                "approval.answered",
                "run.claimed",
                "resume.refused",
                "run.released",
                "store.deleted",
                "store.pruned",
            },
        )
        for entry in quiet:
            self.assertEqual(json.loads(json.dumps(entry)), entry)
            for value in entry.values():
                self.assertIsInstance(value, str | int | float | bool)
        self.assertNotIn("CANARY", json.dumps(quiet))

        told = await _full_session("entry")
        reasons: set[str] = set()
        for entry in told:
            rest = {key: value for key, value in entry.items() if key != "reason"}
            self.assertNotIn("CANARY", json.dumps(rest))
            reason = _get(entry, "reason")
            if isinstance(reason, str) and reason.startswith("CANARY"):
                reasons.add(reason)
        self.assertEqual(sorted(reasons), ["CANARY-HOOK", "CANARY-REASON"])
        self.assertGreater(len([entry for entry in told if "reason" in entry]), 0)


def _ask_call(message: str) -> ToolCallPart:
    form = {"type": "object", "properties": {"answer": {"type": "string"}}}
    arguments = json.dumps({"message": message, "requestedSchema": form})
    return ToolCallPart(call_id="call-ask", name="ask", input=arguments)


def _reply(names: Sequence[str], input: str, ask: str) -> list[ModelStreamPart]:
    calls: list[ModelStreamPart] = [
        ToolCallPart(call_id=f"call-{name}", name=name, input=input) for name in names
    ]
    finish = FinishPart(finish_reason=FinishReason(unified="tool-calls"))
    return [*calls, _ask_call(ask), finish]


async def _desk_session(
    wrap: Callable[[ApprovalDesk], ApprovalDesk],
) -> tuple[list[object], str, ApprovalDesk]:
    """FR-GOV14's session on a durable desk, through `wrap`: requests p and q recorded by u0, e by
    u0 with a short expiry, an elicitation by u1; then answers, a refused resume, the last answers,
    a claim and its release. Returns every value the desk returned, a ready readiness without its
    save port, the run id and the desk.
    """
    clock = MovableClock(1_000)
    world, _ = desk_world(clock)
    desk = wrap(world)
    tools = [write_tool("p"), write_tool("q"), write_tool("e"), ask_tool()]
    agent = agent_of([_reply(["p", "q", "e"], "{}", "Which one?")], clock, "run-", tools)
    asked = interrupts_in(await collect(agent.run("Do it.", durable=desk.durable_run())))

    def by_call(name: str) -> tuple[list[Interrupted], str]:
        found = [e for e in asked if e.request.call is not None and e.request.call.name == name]
        return found, found[0].request.request_id

    (p, p_id), (q, q_id), (e, e_id), (ask, ask_id) = map(by_call, ["p", "q", "e", "ask"])
    run_id = asked[0].state.run_id
    results: list[object] = [
        await desk.record([*p, *q], RecordOptions(assignees=["u1", "u2"], ttl_ms=DAY, asker="u0")),
        await desk.record(e, RecordOptions(assignees=["u1"], ttl_ms=10, asker="u0")),
        await desk.record(ask, RecordOptions(assignees=[], ttl_ms=DAY, asker="u1")),
    ]
    clock.time = 2_000

    def by(actor: str, answer: ApprovalAnswer) -> AnswerInput:
        return AnswerInput(actor=actor, answer=answer)

    results += [
        await desk.answer(p_id, by("u1", Approved())),
        await desk.answer(p_id, by("u2", Denied())),
        await desk.answer(e_id, by("u1", Approved())),
        await desk.answer(ask_id, by("u2", Approved(content={"answer": "x"}))),
        await desk.answer(q_id, by("u1", Denied(action="cancel"))),
        await desk.answer("unknown", by("u1", Approved())),
        await desk.resume_options(run_id),
        await desk.answer(q_id, by("u1", Approved())),
        await desk.answer(ask_id, by("u1", Denied(action="decline"))),
    ]
    ready = await desk.resume_options(run_id)
    assert isinstance(ready, ResumeReady), f"not ready: {ready!r}"
    results += [replace(ready, durable=None), await desk.release(run_id, ready.version)]
    return results, run_id, desk


async def _full_session(content: Literal["none", "entry"]) -> list[AuditEntry]:
    """FR-GOV16's session: a run that a hook denies once and that asks three requests, recorded,
    refused, answered, claimed, released and resumed through audited wrappers, then an audited
    store's delete and prune; canaries everywhere content may be.
    """
    clock = MovableClock(1_000)
    entries: list[AuditEntry] = []
    audit = AuditOptions(sink=entries.append, clock=clock, actor="u0", tenant="A", content=content)
    world, _ = desk_world(clock)
    desk = audited_desk(world, audit)
    tools = [write_tool("send"), write_tool("post"), _wipe(), ask_tool()]
    tool_input = json.dumps({"text": "CANARY-TOOL"})
    reply = _reply(["send", "post", "wipe"], tool_input, "CANARY-ASK")

    def run(script: Sequence[Sequence[ModelStreamPart]], prefix: str) -> Agent:
        return agent_of(script, clock, prefix, tools, "CANARY-HOOK")

    first = audited_agent(run([reply], "a-"), audit)
    asked = interrupts_in(await collect(first.run("CANARY-INPUT", durable=desk.durable_run())))
    await desk.record(asked, RecordOptions(assignees=["u1"], ttl_ms=DAY, asker="u1"))

    def id_of(name: str) -> str:
        return next(
            e.request.request_id
            for e in asked
            if e.request.call is not None and e.request.call.name == name
        )

    run_id = asked[0].state.run_id
    assert isinstance(await desk.resume_options(run_id), ResumePending)
    await desk.answer(
        id_of("send"), AnswerInput(actor="u1", answer=Approved(input={"text": "CANARY-EDIT"}))
    )
    await desk.answer(id_of("post"), AnswerInput(actor="u1", answer=Denied(reason="CANARY-REASON")))
    answer = Approved(content={"answer": "CANARY-CONTENT"})
    await desk.answer(id_of("ask"), AnswerInput(actor="u1", answer=answer))
    claimed = await desk.resume_options(run_id)
    assert isinstance(claimed, ResumeReady), "not ready"
    await desk.release(run_id, claimed.version)
    ready = await desk.resume_options(run_id)
    assert isinstance(ready, ResumeReady), "not ready again"
    second = audited_agent(run([text_turn("CANARY-OUTPUT")], "b-"), audit)
    resumed = await collect(
        second.run(resume=ready.resume, approvals=ready.approvals, durable=ready.durable)
    )
    last = resumed[-1]
    assert isinstance(last, RunFinished) and last.output == "CANARY-OUTPUT"
    store = audited(memory_conversation_store(clock), audit)
    exchange = ConversationExchange(run_id=run_id, input="CANARY-INPUT", output="CANARY-OUTPUT")
    await store.append("c", exchange)
    await store.delete("c")
    await store.prune({"before": 2_000})
    return entries
