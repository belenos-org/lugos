# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The framework-neutral AG-UI handler (ADR 0006, section 4; ADR 0024, section 3).

Refusals before the run are HTTP statuses with no stream; once the run starts, everything is an
event, and failures are `RUN_ERROR`.
"""

import asyncio
import contextlib
import contextvars
import inspect
import json
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Mapping, Sequence
from typing import NoReturn, TypeVar

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Approved,
    Conversation,
    ConversationStore,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    RunFailed,
    RunFinished,
    RunHandle,
    RunnableAgent,
    RunStarted,
    SerializableError,
    UsageReported,
)

from .._domain.events import ActivitySnapshotEvent, AguiEvent
from .._domain.framing import sse_frame
from .._domain.input import read_run_input
from .._domain.mapping import MappingState, map_event, pending_events
from .options import (
    Activities,
    AguiActivity,
    AguiPending,
    AguiRequestContext,
    AguiResume,
    AguiStartContext,
    AguiUnrecorded,
    Interrupts,
    MaybeAwaitable,
    Resume,
    Serve,
    Start,
)

_T = TypeVar("_T")
_SSE = {"content-type": "text/event-stream", "cache-control": "no-cache"}

# An interrupt that no hook recorded cannot be resumed, so it must not look resumable.
_NOT_RECORDED = RunFailed(
    error=SerializableError(
        name="LugosError", message="interrupt_not_recorded", code="interrupt_not_recorded"
    )
)
# A failure of the run's own stream, which the core never produces on purpose.
_BROKEN = RunFailed(error=SerializableError(name="Error", message="broken"))

Pumps = set["asyncio.Task[None]"]

# The runs being served: each pump is kept until it ends, even when nobody reads its frames. A
# pump joins the set `PUMPS` names where it starts, else `_PUMPS`, so that `asgi_app` drains its
# own runs only.
_PUMPS: Pumps = set()
PUMPS: contextvars.ContextVar[Pumps] = contextvars.ContextVar("lugos_ag_ui_pumps")


async def drain(pumps: Pumps) -> None:
    """Wait until every run of `pumps` ends, those that start meanwhile included.

    It sets no bound of its own: a resumed run is detached, so only its tools and its budget end
    it, or the caller cancels the wait.
    """
    while pumps:
        await asyncio.wait(tuple(pumps))


async def settle(value: MaybeAwaitable[_T]) -> _T:
    if inspect.isawaitable(value):
        return await value
    return value


async def once(data: bytes) -> AsyncGenerator[bytes, None]:
    yield data


def refusal(status: int, text: str) -> HttpResponse:
    """Refuse before the run: a status and a fixed text, never an event stream."""
    headers = {"content-type": "text/plain; charset=utf-8"}
    return HttpResponse(status=status, headers=headers, body=once(text.encode()))


def _is_json(request: HttpRequest) -> bool:
    """Return whether the body is declared `application/json`.

    A browser sends any other type that a page may set without a CORS preflight, so the check
    keeps another site from posting a run with the user's cookies (ADR 0006, amendment
    2026-12-12).
    """
    for name, value in request.headers.items():
        if name.lower() == "content-type":
            return value.split(";", 1)[0].strip().lower() == "application/json"
    return False


def _refuse_constant(name: str) -> NoReturn:
    raise ValueError(f"{name} is not JSON")


def _activity(activity: AguiActivity) -> ActivitySnapshotEvent:
    return ActivitySnapshotEvent(
        message_id=activity.message_id,
        activity_type=activity.activity_type,
        content=dict(activity.content),
        replace=activity.replace,
    )


async def _record(
    hook: Interrupts | None, events: Sequence[Interrupted], ctx: AguiRequestContext
) -> Mapping[str, str] | None:
    """Record the interrupts; None when there is no hook or it fails."""
    if hook is None:
        return None
    try:
        return await settle(hook(tuple(events), ctx))
    except Exception:
        return None


async def _pump(
    run: AsyncGenerator[AgentEvent, None],
    ctx: AguiRequestContext,
    hooks: tuple[Interrupts | None, Activities | None],
    write: Callable[[list[AguiEvent]], None],
) -> None:
    """Map the run's events and write their frames until the terminal one.

    The run is consumed to its end even when nobody reads any more: `write` then drops the
    frames. Interrupts are announced, with their activities, only once `interrupts` recorded them.
    """
    interrupts, activities = hooks
    state = MappingState(thread_id=ctx.body.thread_id, run_id=ctx.body.run_id)
    asked: list[Interrupted] = []
    held: list[AguiEvent] = []

    def emit(
        event: AgentEvent, recorded: Mapping[str, str] | None = None, last: Sequence[AguiEvent] = ()
    ) -> None:
        nonlocal state
        state, mapped = map_event(state, event, recorded)
        # An activity follows its event's frames, except a terminal frame, which stays last.
        cut = len(mapped) - 1 if state.ended else len(mapped)
        write([*mapped[:cut], *last, *mapped[cut:]])

    try:
        async for event in run:
            activity = None if activities is None else activities(event)
            own: list[AguiEvent] = [] if activity is None else [_activity(activity)]
            if isinstance(event, Interrupted):
                asked.append(event)
                held.extend(own)
                emit(event)
            elif isinstance(event, RunFinished) and event.stop_reason == "interrupted":
                recorded = await _record(interrupts, asked, ctx)
                if recorded is None:
                    emit(_NOT_RECORDED)
                else:
                    emit(event, recorded, [*held, *own])
            else:
                emit(event, None, own)
            if state.ended:
                return
    except Exception:
        emit(_BROKEN)
    finally:
        await run.aclose()


class _Frames:
    """A body of SSE frames that a pump writes; closing it before its end fires `on_close`."""

    def __init__(self, on_close: Callable[[], None]) -> None:
        self.queue: asyncio.Queue[bytes | None] = asyncio.Queue()
        self.reading = True
        self._on_close = on_close

    def write(self, frames: list[AguiEvent]) -> None:
        for frame in frames if self.reading else []:
            self.queue.put_nowait(sse_frame(frame))

    def __aiter__(self) -> "_Frames":
        return self

    async def __anext__(self) -> bytes:
        chunk = await self.queue.get() if self.reading else None
        if chunk is None:
            self.reading = False
            raise StopAsyncIteration
        return chunk

    async def aclose(self) -> None:
        """Stop reading: later frames are dropped, and a new run is cancelled."""
        if self.reading:
            self.reading = False
            self._on_close()


def _stream(
    run: AsyncGenerator[AgentEvent, None],
    ctx: AguiRequestContext,
    hooks: tuple[Interrupts | None, Activities | None],
    on_close: Callable[[], None],
) -> AsyncIterator[bytes]:
    """Stream the run's events as SSE frames, pumped from now on by a task of their own."""
    frames = _Frames(on_close)
    task = asyncio.ensure_future(_pump(run, ctx, hooks, frames.write))
    pumps = PUMPS.get(_PUMPS)
    pumps.add(task)
    task.add_done_callback(pumps.discard)
    task.add_done_callback(lambda _: frames.queue.put_nowait(None))
    return frames


async def _replayed(agent: str, unrecorded: AguiUnrecorded) -> AsyncGenerator[AgentEvent, None]:
    """Unrecorded interrupt events, replayed as the run that raised them ends: nothing runs."""
    yield RunStarted(run_id=unrecorded.run_id, agent=agent)
    for event in unrecorded.unrecorded:
        yield event
    yield RunFinished(stop_reason="interrupted")


async def _release(resumed: AguiResume) -> None:
    """Give up the claim on a stored run; a failure leaves it claimed, and the answer still goes."""
    if resumed.release is not None:
        with contextlib.suppress(Exception):
            await settle(resumed.release())


def _approves_tool(resumed: AguiResume) -> bool:
    """Whether a resume approves a tool call, which then runs before the run's first event.

    An approved answer counts unless it answers a request with no tool call.
    """
    without_call = {each.request_id for each in resumed.resume.approvals if each.call is None}
    return any(
        isinstance(answer, Approved) and request_id not in without_call
        for request_id, answer in resumed.approvals.items()
    )


async def _releasing(handle: RunHandle, resumed: AguiResume) -> AsyncGenerator[AgentEvent, None]:
    """Pass the resumed run's events, then `release` when no work can have happened.

    That is a run that ended with `run.error` right after `run.started`, with only `usage` events
    between them, whose resume approves no tool call. A durable resume is no exception, since an
    approved tool may have run with nothing saved after the claim (ADR 0020, section 4).
    """
    approves = _approves_tool(resumed)
    seen = "none"
    events = aiter(handle)
    try:
        async for event in events:
            if isinstance(event, RunStarted) and seen == "none":
                seen = "started"
            elif isinstance(event, RunFailed) and seen == "started":
                seen = "refused"
            elif not isinstance(event, UsageReported):
                seen = "progressed"
            yield event
    finally:
        await events.aclose()
        if seen == "refused" and not approves:
            await _release(resumed)


def agui_handler(
    *,
    agent: RunnableAgent,
    start: Start,
    resume: Resume | None = None,
    interrupts: Interrupts | None = None,
    activities: Activities | None = None,
    conversations: ConversationStore | None = None,
) -> Serve:
    """Serve `agent` over AG-UI: a request whose body is a `RunAgentInput` gets the run's events.

    A content type other than `application/json` gets 415; an invalid body gets 400; a hook's
    `HttpResponse` is sent as is; a hook that raises gets 500 with a generic text; otherwise the
    response streams the run's AG-UI events as SSE frames.

    - `start` decides whether and how a new run starts.
    - `resume` handles a body with `resume` entries; without it, such a body gets 400. It gives
      the run to resume, the requests still pending, or the unrecorded interrupt events.
    - `interrupts` records the requests of an interrupted run, with the request context of the
      AG-UI run that raised them, and returns their `expires_at`; without it, or when it fails,
      the run ends with `RUN_ERROR` `interrupt_not_recorded`.
    - `activities` turns an event into an `ACTIVITY_SNAPSHOT`, or into nothing.
    - `conversations` holds the conversations: a new run whose `start` gives a `conversation_id`
      loads and extends it; a resume extends the conversation of the run it resumes.

    A new run stops when the request's signal fires or the body is closed. A resumed run is
    detached: it runs to its end whatever the client does, since an approved tool must not be
    left half done once its run was claimed.
    """
    hooks = (interrupts, activities)

    async def serve(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        if not _is_json(request):
            return refusal(415, "The content type must be application/json.")
        try:
            value: JsonValue = json.loads(request.body, parse_constant=_refuse_constant)
        except (ValueError, RecursionError):
            # A body nested deeper than the parser's stack is as invalid as any other.
            value = None
        body = read_run_input(value)
        if body is None:
            return refusal(400, "The body is not a valid RunAgentInput.")
        resuming = bool(body.resume)
        if resuming and resume is None:
            return refusal(400, "This endpoint does not resume runs.")
        ctx = AguiRequestContext(request=request, body=body)
        cancelled = AbortController()
        run: AsyncGenerator[AgentEvent, None]
        try:
            if resume is None or not resuming:
                started = await settle(
                    start(AguiStartContext(request=request, body=body, resuming=False))
                )
                if isinstance(started, HttpResponse):
                    return started
                if started.input is None:
                    return refusal(400, "The request gives no input to run.")
                named = conversations is not None and started.conversation_id is not None
                handle = agent.run(
                    started.input,
                    context=started.context,
                    signal=AbortSignal.any((signal, cancelled.signal)),
                    model=started.model,
                    conversation=Conversation(store=conversations, id=started.conversation_id)
                    if named and conversations is not None
                    else None,
                    durable=started.durable,
                )
                run = aiter(handle)
            else:
                resumed = await settle(resume(ctx))
                if isinstance(resumed, HttpResponse):
                    return resumed
                if isinstance(resumed, AguiPending):
                    pending = [(each.request, each.expires_at) for each in resumed.pending]
                    events = pending_events(
                        thread_id=body.thread_id,
                        run_id=body.run_id,
                        pending=pending,
                        lugos_run_id=resumed.run_id,
                    )
                    frames = b"".join(sse_frame(event) for event in events)
                    return HttpResponse(status=200, headers=_SSE, body=once(frames))
                if isinstance(resumed, AguiUnrecorded):
                    run = _replayed(agent.name, resumed)
                else:
                    try:
                        # A resume never gets a conversation id: it extends its stored run's one.
                        handle = agent.run(
                            resume=resumed.resume,
                            approvals=resumed.approvals,
                            context=resumed.context,
                            model=resumed.model,
                            conversation=None
                            if conversations is None
                            else Conversation(store=conversations),
                            durable=resumed.durable,
                        )
                    except Exception:
                        await _release(resumed)
                        raise
                    run = _releasing(handle, resumed)
        except Exception:
            return refusal(500, "The run could not start.")
        on_close = cancelled.abort if not resuming else lambda: None
        return HttpResponse(status=200, headers=_SSE, body=_stream(run, ctx, hooks, on_close))

    return serve
