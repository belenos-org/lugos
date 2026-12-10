# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The AG-UI mapping (ADR 0006, section 3): a pure, synchronous fold over a run's events.

Each lugos event is mapped when it arrives; nothing waits for the next one. No timestamps, no ids
of its own, no I/O: the same events always give the same AG-UI events.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace

from lugos.core import (
    UNSET,
    AgentEvent,
    ApprovalRequest,
    DecisionMade,
    Deny,
    Guide,
    Interrupted,
    JsonSchema,
    JsonValue,
    RunFailed,
    RunFinished,
    RunStarted,
    SerializableError,
    StepStarted,
    StopReason,
    TextDelta,
    ToolCalled,
    ToolResultReported,
    UsageReported,
    json_text,
    result_from_events,
    usage_to_json,
)

from .events import (
    AguiEvent,
    AguiInterrupt,
    CustomEvent,
    RunErrorEvent,
    RunFinishedEvent,
    RunFinishedOutcome,
    RunStartedEvent,
    StepFinishedEvent,
    StepStartedEvent,
    TextMessageContentEvent,
    TextMessageEndEvent,
    TextMessageStartEvent,
    TokenUsage,
    ToolCallArgsEvent,
    ToolCallEndEvent,
    ToolCallResultEvent,
    ToolCallStartEvent,
)

PROTOCOL_VERSION = "1.0"

Recorded = Mapping[str, str]
"""The `expires_at` recorded for each request, by `request_id`."""


@dataclass(frozen=True, slots=True, kw_only=True)
class MappingState:
    """What the fold remembers between events.

    The open step and text message; the text message of the current reply (a discarded reply's,
    or a tool call's parent); the usage and the requests so far; and whether a terminal event was
    mapped, after which nothing follows.
    """

    thread_id: str
    run_id: str
    step: int | None = None
    message: str | None = None
    reply: str | None = None
    usage: tuple[UsageReported, ...] = ()
    requests: tuple[ApprovalRequest, ...] = ()
    ended: bool = False


Mapped = tuple[MappingState, list[AguiEvent]]


def _close(state: MappingState, step: bool) -> Mapped:
    """Close the open text message, then, when `step` is set, the open step."""
    events: list[AguiEvent] = []
    if state.message is not None:
        events.append(TextMessageEndEvent(message_id=state.message))
    if step and state.step is not None:
        events.append(StepFinishedEvent(step_name=f"step-{state.step}"))
    return replace(state, message=None, step=None if step else state.step), events


def _usage(state: MappingState) -> tuple[TokenUsage, ...] | None:
    """Sum the run's usage, only when no term is estimated: AG-UI forbids an unknown count."""
    usage = result_from_events(state.usage).usage
    if usage.estimated:
        return None
    return (TokenUsage(input_tokens=usage.input_tokens, output_tokens=usage.output_tokens),)


def _response_schema(requested_schema: JsonSchema) -> JsonSchema:
    """Describe what an elicitation's answer must be: MCP's `ElicitResult` (ADR 0007, section 4)."""
    accept: JsonValue = {
        "type": "object",
        "properties": {"action": {"const": "accept"}, "content": requested_schema},
        "required": ["action", "content"],
        "additionalProperties": False,
    }
    refuse: JsonValue = {
        "type": "object",
        "properties": {"action": {"enum": ["decline", "cancel"]}},
        "required": ["action"],
        "additionalProperties": False,
    }
    return {"oneOf": [accept, refuse]}


def _interrupt(request: ApprovalRequest, recorded: Recorded | None) -> AguiInterrupt:
    asked, unknown, call = request.elicitation, request.outcome_unknown, request.call
    lugos: dict[str, JsonValue] = {}
    if request.effect is not None:
        lugos["effect"] = request.effect
    if asked is not None:
        lugos["requestedSchema"] = asked.requested_schema
    if unknown is not None:
        lugos["idempotencyKey"] = unknown.key
    kind = "outcome_unknown" if unknown else "tool_approval" if call else "approval"
    return AguiInterrupt(
        id=request.request_id,
        reason="elicitation" if asked else kind,
        message=request.reason if asked is None else asked.message,
        tool_call_id=None if call is None else call.call_id,
        response_schema=None if asked is None else _response_schema(asked.requested_schema),
        expires_at=None if recorded is None else recorded.get(request.request_id),
        metadata={"lugos": lugos} if lugos else None,
    )


def _outcome(
    state: MappingState, stop: StopReason, recorded: Recorded | None
) -> RunFinishedOutcome:
    if stop == "end":
        return RunFinishedOutcome(type="success")
    if stop != "interrupted":
        return RunFinishedOutcome(type="cancelled")
    interrupts = tuple(_interrupt(request, recorded) for request in state.requests)
    return RunFinishedOutcome(type="interrupt", interrupts=interrupts)


def _failure(state: MappingState, error: SerializableError) -> RunErrorEvent:
    """Give a failed run a fixed message: never the error's own, which may carry internals."""
    message = "The run failed." if error.code is None else f"The run failed ({error.code})."
    return RunErrorEvent(message=message, code=error.code, usage=_usage(state))


def _terminal(
    state: MappingState, event: RunFinished | RunFailed, recorded: Recorded | None
) -> AguiEvent:
    if isinstance(event, RunFailed):
        return _failure(state, event.error)
    return RunFinishedEvent(
        thread_id=state.thread_id,
        run_id=state.run_id,
        outcome=_outcome(state, event.stop_reason, recorded),
        result=UNSET if event.output is None else event.output,
        usage=_usage(state),
        metadata={"lugos": {"stopReason": event.stop_reason}},
    )


def _started(state: MappingState, lugos_run_id: str | None) -> RunStartedEvent:
    """`RUN_STARTED` with the client's ids; the lugos run id, when known, only in its metadata."""
    return RunStartedEvent(
        thread_id=state.thread_id,
        run_id=state.run_id,
        protocol_version=PROTOCOL_VERSION,
        metadata=None if lugos_run_id is None else {"lugos": {"runId": lugos_run_id}},
    )


def _text(state: MappingState, event: TextDelta) -> Mapped:
    content = TextMessageContentEvent(message_id=event.message_id, delta=event.delta)
    if state.message == event.message_id:
        return state, [content]
    closed, events = _close(state, False)
    opened = TextMessageStartEvent(message_id=event.message_id, role="assistant")
    state = replace(closed, message=event.message_id, reply=event.message_id)
    return state, [*events, opened, content]


def _others(state: MappingState, event: AgentEvent, recorded: Recorded | None) -> Mapped:
    """Map one event that leaves the open message closed."""
    match event:
        case RunStarted(run_id=lugos_run_id):
            return state, [_started(state, lugos_run_id)]
        case StepStarted(step=step):
            started = StepStartedEvent(step_name=f"step-{step}")
            return replace(state, step=step, reply=None), [started]
        case UsageReported(usage=usage):
            value: JsonValue = {"usage": usage_to_json(usage)}
            custom = CustomEvent(name="lugos.usage", value=value)
            return replace(state, usage=(*state.usage, event)), [custom]
        case DecisionMade(hook=hook, decision=decision):
            # A reply that `afterModel` guides or denies is discarded: its text was streamed.
            discards = hook == "afterModel" and isinstance(decision, Guide | Deny)
            if not discards or state.reply is None:
                return state, []
            custom = CustomEvent(name="lugos.discarded", value={"messageId": state.reply})
            return replace(state, reply=None), [custom]
        case ToolCalled(call=call):
            return state, [
                ToolCallStartEvent(
                    tool_call_id=call.call_id,
                    tool_call_name=call.name,
                    parent_message_id=state.reply,
                ),
                ToolCallArgsEvent(tool_call_id=call.call_id, delta=call.input),
                ToolCallEndEvent(tool_call_id=call.call_id),
            ]
        case ToolResultReported(result=result):
            return state, [
                ToolCallResultEvent(
                    message_id=f"{result.call_id}-result",
                    tool_call_id=result.call_id,
                    content=json_text(result.output),
                    role="tool",
                )
            ]
        case Interrupted(request=request):
            return replace(state, requests=(*state.requests, request)), []
        case RunFinished() | RunFailed():
            return replace(state, ended=True), [_terminal(state, event, recorded)]
        case _:
            return state, []


def map_event(state: MappingState, event: AgentEvent, recorded: Recorded | None = None) -> Mapped:
    """Map one event; before a terminal event, the open message and step close; after it, nothing.

    `recorded` gives the `expires_at` of each request when an interrupted run finishes.
    """
    if state.ended:
        return state, []
    if isinstance(event, TextDelta):
        return _text(state, event)
    closed, events = _close(state, isinstance(event, RunFinished | RunFailed | StepStarted))
    mapped, more = _others(closed, event, recorded)
    return mapped, [*events, *more]


def agui_events(
    *,
    events: Iterable[AgentEvent],
    thread_id: str,
    run_id: str,
    interrupts: Recorded | None = None,
) -> list[AguiEvent]:
    """Map a run's events to AG-UI events, with the client's `thread_id` and `run_id`.

    The lugos run id travels only in `RUN_STARTED`'s `metadata.lugos.runId`. `interrupts` gives
    the `expires_at` the application recorded for each request of an interrupted run. Run state,
    decision reasons and feedback, instructions and error messages are never part of the result.
    """
    state = MappingState(thread_id=thread_id, run_id=run_id)
    out: list[AguiEvent] = []
    for event in events:
        state, mapped = map_event(state, event, interrupts)
        out.extend(mapped)
    return out


def pending_events(
    *,
    thread_id: str,
    run_id: str,
    pending: Sequence[tuple[ApprovalRequest, str | None]],
    lugos_run_id: str | None,
) -> list[AguiEvent]:
    """Map a run that does not run: `RUN_STARTED`, then an interrupt outcome listing the requests.

    AG-UI allows it when a resume does not answer every request still pending.
    """
    requests = tuple(request for request, _ in pending)
    state = MappingState(thread_id=thread_id, run_id=run_id, requests=requests)
    recorded = {request.request_id: at for request, at in pending if at is not None}
    finished = RunFinished(stop_reason="interrupted")
    return [_started(state, lugos_run_id), _terminal(state, finished, recorded)]
