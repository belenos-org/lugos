# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The router (ADR 0006, section 5; ADR 0007, sections 3, 4 and 6; ADR 0024, section 3).

An AG-UI run route per agent through `agui_handler`, and an approval queue, with no web framework.
Answers are written only by a resume, after every check passed; an elicitation is bound to the
actor of the request that raised it.
"""

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Literal
from urllib.parse import quote, unquote, urlsplit

from lugos.core import (
    AbortSignal,
    ApprovalAnswer,
    ApprovalRecord,
    ConversationStore,
    HttpRequest,
    HttpResponse,
    Interrupted,
    LugosConfigError,
    RunnableAgent,
    approval_record_to_json,
    json_text,
)
from lugos.hitl import (
    AnswerInput,
    ApprovalDesk,
    RecordOptions,
    ResumeEnded,
    ResumePending,
    ResumeReady,
    ResumeUnavailable,
    ResumeUnrecorded,
)

from .._domain.resume import ResumePlan, iso_time, plan_resume, request_of
from .handler import agui_handler, once, refusal, settle
from .options import (
    Activities,
    AguiPending,
    AguiPendingRequest,
    AguiRequestContext,
    AguiResume,
    AguiStartContext,
    AguiUnrecorded,
    MaybeAwaitable,
    RecordedInterrupts,
    Serve,
    Start,
)


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiRefusal:
    """A resume the router refused before the desk, as `on_refusal` sees it.

    `run_id` is the run the records read name, when they name exactly one; `request_ids` are the
    ids the resume entries answer, in order.
    """

    status: Literal[400, 403, 404, 409]
    actor: str
    request_ids: tuple[str, ...]
    run_id: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiAssignContext:
    """What `assign` sees besides the interrupts: the request that raised them and its actor."""

    request: HttpRequest
    actor: str


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiApprovals:
    """Who acts, who may answer, and who is assigned, for how long: the application's policy.

    - `actor` resolves the caller from the request, or returns an `HttpResponse` (for example 401)
      sent as is; it runs before any lookup. When a run interrupts, it also resolves the asker
      from the request whose execution raised the interrupts; if it returns a response or raises,
      nothing is recorded and the run ends with `interrupt_not_recorded`.
    - `can_answer` sees the answer the actor would give (`Approved` with an `input` that edits the
      tool call or an elicitation's `content`, or `Denied`), so the application decides whether
      this actor may approve, edit or deny this request. It consents only by returning exactly
      `True`; any other value refuses with 403, and raising gives 500. An elicitation answered by
      anyone but its asker gets 403 before `can_answer` is asked.
    - `assign` gives the assignees and time to live of an interrupted run's requests, from the
      interrupt events, the request that raised them and its actor. An elicitation is assigned to
      that actor alone, whatever `assign` returns.
    - `on_refusal`, optional, is awaited before each resume the router refuses before the desk: a
      record of another agent's run (404), a refusal of the resume plan (400, 403, 404, 409) or by
      `can_answer` (403). If it raises, the answer is 500 and the desk is not called. Refusals the
      desk writes, the responses of `actor` and `start` and a raising `can_answer` are not
      reported.

    Each hook may be synchronous or asynchronous.
    """

    desk: ApprovalDesk
    actor: Callable[[HttpRequest], MaybeAwaitable[str | HttpResponse]]
    can_answer: Callable[[str, ApprovalRecord, ApprovalAnswer], MaybeAwaitable[object]]
    assign: Callable[[Sequence[Interrupted], AguiAssignContext], MaybeAwaitable[RecordOptions]]
    on_refusal: Callable[[AguiRefusal], MaybeAwaitable[None]] | None = None


_REFUSALS = {
    400: "The resume entries are not valid.",
    403: "The actor may not answer these requests.",
    404: "The request or its run is unknown.",
    409: "The requests were already answered or resumed.",
    500: "The request could not be completed.",
}
# The status of each refused answer write: another writer, a gone record, a desk's checks.
_WRITTEN = {"conflict": 409, "missing": 404, "invalid": 400, "forbidden": 403}
_HOOKS = (("desk", "desk"), ("actor", "actor"), ("can_answer", "canAnswer"), ("assign", "assign"))


def _refuse(status: int) -> HttpResponse:
    return refusal(status, _REFUSALS[status])


def _name(segment: str) -> str | None:
    """Decode an agent name once, as the reference's route decodes its parameter.

    An encoded `/` stays `%2F`; a malformed escape or bytes that are not UTF-8 give None.
    """
    if re.search("%(?![0-9A-Fa-f]{2})", segment):
        return None
    kept = re.sub("%2[Ff]", lambda found: "%25" + found[0][1:], segment)
    try:
        return unquote(kept, errors="strict")
    except UnicodeDecodeError:
        return None


def _check(agents: Mapping[str, RunnableAgent], approvals: AguiApprovals | None) -> None:
    """Raise `LugosConfigError` for a missing hook, a bad `on_refusal` or a shared agent name.

    Approvals fail closed, and a run resumes only on the route of the agent whose name its stored
    state records.
    """
    if approvals is not None:
        for field, name in _HOOKS:
            if getattr(approvals, field) is None:
                raise LugosConfigError(f"lugos: approvals.{name} is required.")
        if approvals.on_refusal is not None and not callable(approvals.on_refusal):
            raise LugosConfigError("lugos: approvals.onRefusal must be a function.")
    seen: set[str] = set()
    for agent in agents.values():
        if agent.name in seen:
            raise LugosConfigError(
                f"lugos: two agents are named '{agent.name}'; agent names must be distinct."
            )
        seen.add(agent.name)


def _resumer(
    agent: str, start: Start, approvals: AguiApprovals
) -> Callable[
    [AguiRequestContext], MaybeAwaitable[HttpResponse | AguiResume | AguiPending | AguiUnrecorded]
]:
    """Return the `resume` hook of the handler of `agent`: the order of ADR 0006, section 5.

    A run that another agent recorded reads as unknown (404) before anything is written, and
    stays resumable on its own route.
    """
    desk = approvals.desk

    async def resume(
        ctx: AguiRequestContext,
    ) -> HttpResponse | AguiResume | AguiPending | AguiUnrecorded:
        actor = await settle(approvals.actor(ctx.request))
        if isinstance(actor, HttpResponse):
            return actor
        entries = ctx.body.resume or ()
        records = [await desk.get(entry.interrupt_id) for entry in entries]
        run_ids = list(dict.fromkeys(record.run_id for record in records if record is not None))

        async def refused(status: Literal[400, 403, 404, 409]) -> HttpResponse:
            if approvals.on_refusal is not None:
                reported = AguiRefusal(
                    status=status,
                    actor=actor,
                    run_id=run_ids[0] if len(run_ids) == 1 else None,
                    request_ids=tuple(entry.interrupt_id for entry in entries),
                )
                await settle(approvals.on_refusal(reported))
            return _refuse(status)

        for run_id in run_ids:
            if await desk.run_agent(run_id) != agent:
                return await refused(404)
        plan = plan_resume(entries, records, actor)
        if not isinstance(plan, ResumePlan):
            return await refused(plan)
        for each in plan.answers:
            if await settle(approvals.can_answer(actor, each.record, each.answer)) is not True:
                return await refused(403)
        started = await settle(
            start(AguiStartContext(request=ctx.request, body=ctx.body, resuming=True))
        )
        if isinstance(started, HttpResponse):
            return started
        for each in plan.answers:
            written = await desk.answer(
                each.record.request_id, AnswerInput(actor=actor, answer=each.answer)
            )
            # A desk refusal stops the resume; an expired request resumes as denied (`expired`).
            if written.kind not in ("ok", "expired"):
                return _refuse(_WRITTEN[written.kind])
        ready = await desk.resume_options(plan.run_id, agent=agent)
        match ready:
            case ResumeReady():
                run_id, version = plan.run_id, ready.version

                async def release() -> None:
                    await desk.release(run_id, version)

                return AguiResume(
                    resume=ready.resume,
                    approvals=ready.approvals,
                    release=release,
                    durable=ready.durable,
                    context=started.context,
                    model=started.model,
                )
            # Interrupts saved but never recorded go through `interrupts` again: the asker is
            # this actor.
            case ResumeUnrecorded():
                return AguiUnrecorded(unrecorded=ready.requests, run_id=plan.run_id)
            # A live lease or an ended run gives 409.
            case ResumeUnavailable() if ready.reason == "missing":
                return _refuse(404)
            case ResumeUnavailable() | ResumeEnded():
                return _refuse(409)
            case ResumePending():
                pending = [
                    AguiPendingRequest(
                        request=request_of(record), expires_at=iso_time(record.expires_at)
                    )
                    for record in ready.pending
                ]
                return AguiPending(pending=pending, run_id=plan.run_id)

    return resume


def _recorder(
    approvals: AguiApprovals,
) -> Callable[[Sequence[Interrupted], AguiRequestContext], MaybeAwaitable[RecordedInterrupts]]:
    """Return the `interrupts` hook of the handler.

    It resolves the asker from the request that raised the interrupts, records the requests, and
    returns their `expires_at`. Without an asker it raises, so nothing is recorded and the handler
    ends the run with `interrupt_not_recorded`.
    """

    async def record(events: Sequence[Interrupted], ctx: AguiRequestContext) -> RecordedInterrupts:
        actor = await settle(approvals.actor(ctx.request))
        if isinstance(actor, HttpResponse):
            raise RuntimeError("the asker is not resolved")
        assign = AguiAssignContext(request=ctx.request, actor=actor)
        options = await settle(approvals.assign(events, assign))
        writes = await approvals.desk.record(events, replace(options, asker=actor))
        return {each.record.request_id: iso_time(each.record.expires_at) for each in writes}

    return record


def _path(prefix: str) -> str:
    """Return the prefix as a request's path holds it: after a slash, percent-encoded."""
    encoded = quote(prefix, safe="/%!$&'()*+,;=:@[]|")
    return encoded if encoded.startswith("/") or not encoded else f"/{encoded}"


def agui_router(
    *,
    agents: Mapping[str, RunnableAgent],
    start: Start,
    approvals: AguiApprovals | None = None,
    activities: Activities | None = None,
    conversations: ConversationStore | None = None,
    prefix: str = "",
) -> Serve:
    """Serve each agent over AG-UI at `POST {prefix}/agents/{name}/runs`, and the queue.

    A body with `resume` entries resumes a run; an unknown name gets 404 `Unknown agent.`. With
    `approvals`, `GET {prefix}/approvals` gives the actor's pending requests as JSON. Any other
    path or method gets 404 `Not found.`. Every agent is served by `agui_handler` with `start`,
    `activities` and `conversations`. The router keeps no state of its own and makes no network
    call: the approval store is the caller's adapter. Raises `LugosConfigError` for a missing
    approvals hook, an `on_refusal` that is not callable or two agents with the same name.
    """
    _check(agents, approvals)
    base = _path(prefix)
    handlers = {
        name: agui_handler(
            agent=agent,
            start=start,
            resume=None if approvals is None else _resumer(agent.name, start, approvals),
            interrupts=None if approvals is None else _recorder(approvals),
            activities=activities,
            conversations=conversations,
        )
        for name, agent in agents.items()
    }

    async def queue(request: HttpRequest) -> HttpResponse:
        assert approvals is not None
        try:
            actor = await settle(approvals.actor(request))
            if isinstance(actor, HttpResponse):
                return actor
            records = await approvals.desk.queue(actor)
        except Exception:
            return _refuse(500)
        body = json_text([approval_record_to_json(record) for record in records]).encode()
        headers = {"content-type": "application/json;charset=utf-8"}
        return HttpResponse(status=200, headers=headers, body=once(body))

    async def serve(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        path = urlsplit(request.url).path
        route = path[len(base) :].split("/") if path.startswith(base) else []
        match route:
            case ["", "agents", name, "runs"] if request.method == "POST":
                decoded = _name(name)
                handler = None if decoded is None else handlers.get(decoded)
                if handler is None:
                    return refusal(404, "Unknown agent.")
                return await handler(request, signal)
            case ["", "approvals"] if request.method == "GET" and approvals is not None:
                return await queue(request)
            case _:
                return refusal(404, "Not found.")

    return serve
