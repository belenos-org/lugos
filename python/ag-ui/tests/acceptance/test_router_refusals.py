# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/acceptance/refusals.test.ts
"""The router's own resume refusals reported through `on_refusal` (ADR 0020, section 5).

FR-FU8 and FR-FU9, through the package's entry point, with raw requests served in process.
"""

import asyncio
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field, replace
from typing import Never

from lugos.ag_ui import (
    AguiApprovals,
    AguiAssignContext,
    AguiRefusal,
    AguiStart,
    AguiStartContext,
    agui_router,
)
from lugos.core import (
    AbortController,
    Agent,
    ApprovalAnswer,
    ApprovalRecord,
    ApprovalStore,
    Budget,
    Clock,
    HttpResponse,
    Interrupted,
    JsonValue,
    LugosConfigError,
    ModelPort,
    ModelStreamPart,
    Tool,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    AnswerOutcome,
    ApprovalDesk,
    RecordOptions,
    ResumeReadiness,
    ask_tool,
    memory_approval_store,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

from ..support.client import read_text, within
from ..support.router import (
    ASK,
    DAY,
    FUTURE,
    Ctx,
    Latch,
    Log,
    MovableClock,
    approval_tool,
    call_turn,
    frames_of,
    header_actor,
    new_run_body,
    raw_request,
    resolved,
    response_of,
    resume_body,
    text_turn,
    tool_turn,
)

OnRefusal = Callable[[AguiRefusal], Awaitable[None] | None]
CanAnswer = Callable[[str, ApprovalRecord, ApprovalAnswer], object]


def _editor(actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
    return actor == "editor"


@dataclass(slots=True)
class _Policy:
    """`can_answer`, the `start` refusal on resume and the desk's answer writes, as set."""

    can_answer: CanAnswer = _editor
    refuse_resume: HttpResponse | None = None
    refuse_writes: bool = False


@dataclass(slots=True)
class _Calls:
    """The desk's answer writes and resume reads, counted."""

    answer: int = 0
    resume_options: int = 0


class _Watched(ApprovalDesk):
    """A memory desk that counts its answer writes and resume reads, and refuses writes on cue."""

    def __init__(self, store: ApprovalStore, clock: Clock, policy: _Policy, calls: _Calls) -> None:
        super().__init__(store, clock, None)
        self._policy = policy
        self._calls = calls

    async def answer(self, request_id: str, input: AnswerInput) -> AnswerOutcome:
        self._calls.answer += 1
        if self._policy.refuse_writes:
            return AnswerOutcome(kind="invalid")
        return await super().answer(request_id, input)

    async def resume_options(self, run_id: str, *, agent: str | None = None) -> ResumeReadiness:
        self._calls.resume_options += 1
        return await super().resume_options(run_id, agent=agent)


@dataclass(frozen=True, slots=True, kw_only=True)
class _NewRun:
    ids: list[str]
    run_id: str


@dataclass
class _Served:
    """A router serving `writer` (approval tools `publish` and `archive`, and `ask`) and `rival`.

    A memory desk at 2200-01-01. The actor is the `x-actor` header, else 401; `can_answer` allows
    the editor; `policy` changes `can_answer`, the `start` refusal on resume and the desk's answer
    writes. `calls` counts the desk's answer and resume reads.
    """

    on_refusal: OnRefusal | None = None
    log: Log = field(default_factory=Log)
    queue: list[ModelPort] = field(default_factory=lambda: [])
    calls: _Calls = field(default_factory=_Calls)
    policy: _Policy = field(default_factory=_Policy)

    def __post_init__(self) -> None:
        self.desk = _Watched(memory_approval_store(), MovableClock(FUTURE), self.policy, self.calls)
        policy = self.policy

        def agent(name: str) -> Agent:
            tools: list[Tool[Never]] = [
                approval_tool("publish", self.log),
                approval_tool("archive", self.log),
                ask_tool(),
            ]
            return define_agent(
                name=name,
                model=fake_model([]),
                tools=tools,
                budget=Budget(max_steps=6),
                clock=fixed_clock(0),
                ids=sequential_ids(f"{name}-"),
            )

        def can_answer(actor: str, record: ApprovalRecord, answer: ApprovalAnswer) -> object:
            return policy.can_answer(actor, record, answer)

        def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        self.approvals = AguiApprovals(
            desk=self.desk,
            actor=header_actor,
            can_answer=can_answer,
            assign=assign,
            on_refusal=self.on_refusal,
        )

        def start(ctx: AguiStartContext) -> AguiStart | HttpResponse:
            if ctx.resuming and policy.refuse_resume is not None:
                return policy.refuse_resume
            model = self.queue.pop(0) if self.queue else None
            return AguiStart(input="Publish.", context=Ctx("run"), model=model)

        self.app = agui_router(
            agents={"writer": agent("writer"), "rival": agent("rival")},
            start=start,
            approvals=self.approvals,
        )

    async def new_run(self, run_id: str, *turns: Sequence[ModelStreamPart]) -> _NewRun:
        self.queue.append(fake_model(turns))
        request = raw_request("/agents/writer/runs", new_run_body(run_id), "author")
        read = await frames_of(await self.app(request, AbortController().signal))
        return _NewRun(ids=read.interrupts, run_id=str(read.lugos_run_id))

    async def resume(
        self, entries: Sequence[JsonValue], actor: str | None = "editor", agent: str = "writer"
    ) -> HttpResponse:
        request = raw_request(f"/agents/{agent}/runs", resume_body("resume", entries), actor)
        return await self.app(request, AbortController().signal)


async def _seen(response: HttpResponse) -> list[int | str]:
    """Return the status and body text of a response; a stream counts as its status alone.

    The stream is read to its end all the same, so that its run ends, as it does in the
    reference, whose run goes on whether its body is read or not.
    """
    text = await read_text(response)
    return [response.status] if 200 <= response.status < 300 else [response.status, text]


@dataclass(frozen=True, slots=True, kw_only=True)
class _Scenario:
    out: list[list[int | str]]
    p: str
    q: str
    o: str
    e: str
    one: _NewRun
    two: _NewRun
    asked: _NewRun


async def _scenario(on_refusal: OnRefusal | None = None) -> _Scenario:
    """Post every resume of FR-FU8, in order, on a fresh router.

    The pre-desk refusals first (another agent's run 404, unknown request 404, two runs 400,
    invalid payload 400, an elicitation answered by another actor 403, can_answer 403, then an
    accepted resume and a contradicting answer 409), then those the router does not report (the
    caller's 401 and 429, a raising can_answer 500, the desk's 400 on a write and 409 on an ended
    run) and an accepted resume. Returns what each response showed and the ids involved.
    """
    s = _Served(on_refusal)
    one = await s.new_run("r1", tool_turn(["publish", "archive"]))
    two = await s.new_run("r2", tool_turn(["publish"]))
    asked = await s.new_run("r3", call_turn(("ask", ASK)))
    p, q = one.ids
    (o,) = two.ids
    (e,) = asked.ids
    both = [resolved(p), resolved(q)]
    out: list[list[int | str]] = []

    async def record(response: HttpResponse) -> None:
        out.append(await _seen(response))

    # Refused before the desk.
    await record(await s.resume(both, agent="rival"))
    await record(await s.resume([resolved(p), resolved("unknown")]))
    await record(await s.resume([resolved(p), resolved(o)]))
    await record(await s.resume([resolved(p, {"answer": "maybe"}), resolved(q)]))
    await record(await s.resume([resolved(e, {"action": "decline"})]))
    s.policy.can_answer = lambda _actor, answered, _answer: answered.request_id != q
    await record(await s.resume(both))
    s.policy.can_answer = _editor
    s.queue.append(fake_model([text_turn("Done.")]))
    await record(await s.resume([resolved(o)]))
    await record(await s.resume([resolved(o, {"answer": "denied", "reason": "No."})]))

    # Not reported: the caller's own responses, a raising can_answer, the desk's refusals.
    await record(await s.resume(both, actor=None))
    s.policy.refuse_resume = response_of(429, "Slow down.")
    await record(await s.resume(both))
    s.policy.refuse_resume = None

    def down(_actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
        raise RuntimeError("the policy service is down")

    s.policy.can_answer = down
    await record(await s.resume(both))
    s.policy.can_answer = _editor
    s.policy.refuse_writes = True
    await record(await s.resume(both))
    s.policy.refuse_writes = False
    await record(await s.resume([resolved(o)]))
    s.queue.append(fake_model([text_turn("Done.")]))
    await record(await s.resume(both))
    return _Scenario(out=out, p=p, q=q, o=o, e=e, one=one, two=two, asked=asked)


def _no(_actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> bool:
    return False


class RefusalsTest(OfflineAsyncTestCase):
    """FR-FU8 and FR-FU9: refusals before the desk, reported and awaited."""

    async def test_fr_fu8(self) -> None:
        """FR-FU8: given the Elysia plugin with approvals.onRefusal and resumes it refuses before
        the desk (a record of another agent's run 404, each refusal of the resume plan 400, 403,
        404 and 409, a refusal by canAnswer 403), resumes refused by the desk, by the caller's
        actor or start Response, by a throwing canAnswer (500), or accepted, then onRefusal given
        as a non-function, when the resumes are posted and the plugin is built, then onRefusal is
        called once per pre-desk refusal, before the response, with status, actor, runId when one
        run is known and the answers' requestIds; it is not called for the others; without
        onRefusal every response is as today; a non-function onRefusal is refused when the
        plugin is built, as a missing required hook is
        """
        reported: list[AguiRefusal] = []
        with_hook = await _scenario(reported.append)
        p, q, o, e = with_hook.p, with_hook.q, with_hook.o, with_hook.e
        one, two, asked = with_hook.one, with_hook.two, with_hook.asked
        statuses = [seen[0] for seen in with_hook.out]
        self.assertEqual(
            statuses, [404, 404, 400, 400, 403, 403, 200, 409, 401, 429, 500, 400, 409, 200]
        )
        self.assertEqual(
            reported,
            [
                AguiRefusal(status=404, actor="editor", run_id=one.run_id, request_ids=(p, q)),
                AguiRefusal(
                    status=404, actor="editor", run_id=one.run_id, request_ids=(p, "unknown")
                ),
                AguiRefusal(status=400, actor="editor", request_ids=(p, o)),
                AguiRefusal(status=400, actor="editor", run_id=one.run_id, request_ids=(p, q)),
                AguiRefusal(status=403, actor="editor", run_id=asked.run_id, request_ids=(e,)),
                AguiRefusal(status=403, actor="editor", run_id=one.run_id, request_ids=(p, q)),
                AguiRefusal(status=409, actor="editor", run_id=two.run_id, request_ids=(o,)),
            ],
        )

        # Without on_refusal, every response is the same, status and body.
        without = await _scenario()
        self.assertEqual(without.out, with_hook.out)

        # Awaited before the response: the 403 waits for the hook.
        gate = Latch()
        order: list[str] = []

        async def held(_refusal: AguiRefusal) -> None:
            order.append("hook started")
            await gate.wait()
            order.append("hook done")

        s = _Served(held)
        (r,) = (await s.new_run("r1", tool_turn(["publish"]))).ids
        s.policy.can_answer = _no

        async def answered() -> None:
            response = await s.resume([resolved(r)])
            order.append(f"response {response.status}")

        pending = asyncio.ensure_future(answered())
        await asyncio.sleep(0.02)
        self.assertEqual(order, ["hook started"])
        gate.open()
        await within(pending, "the response")
        self.assertEqual(order, ["hook started", "hook done", "response 403"])

        # A non-callable on_refusal is refused when the router is built, as a missing hook is.
        # Python's types refuse both hooks; `replace` builds them as a caller without a type
        # checker could.
        approvals = _Served().approvals
        agents = {
            "writer": define_agent(name="writer", model=fake_model([]), budget=Budget(max_steps=1))
        }

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Hi")

        def build(hooks: AguiApprovals) -> Callable[[], object]:
            return lambda: agui_router(agents=agents, start=start, approvals=hooks)

        missing = replace(approvals, can_answer=None)
        self.assertRaises(LugosConfigError, build(missing))
        with self.assertRaises(LugosConfigError) as raised:
            build(replace(approvals, on_refusal="audit"))()
        self.assertEqual(str(raised.exception), "lugos: approvals.onRefusal must be a function.")

        def audit(_refusal: AguiRefusal) -> None:
            return None

        build(replace(approvals, on_refusal=audit))()

    async def test_fr_fu9(self) -> None:
        """FR-FU9: given onRefusal that throws, and one that rejects, when a resume is refused
        before the desk, then the plugin answers 500 (the desk is not called)
        """

        def raises(_refusal: AguiRefusal) -> None:
            raise RuntimeError("the audit sink is down")

        async def rejects(_refusal: AguiRefusal) -> None:
            raise RuntimeError("the audit sink is down")

        hooks: list[OnRefusal] = [raises, rejects]
        for on_refusal in hooks:
            s = _Served(on_refusal)
            (r,) = (await s.new_run("r1", tool_turn(["publish"]))).ids
            s.policy.can_answer = _no
            refused = await s.resume([resolved(r)])
            self.assertEqual(refused.status, 500)
            self.assertEqual(s.calls, _Calls(answer=0, resume_options=0))
            stored = await s.desk.get(r)
            self.assertEqual(None if stored is None else stored.status, "pending")
            self.assertEqual(s.log.started, [])
