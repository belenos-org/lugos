# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The events of a run: the single source of truth of what it did."""

from dataclasses import dataclass
from typing import Final, Literal, TypeAlias, get_args

from .decision import (
    HOOK_NAMES,
    ApprovalRequest,
    Decision,
    HookName,
    approval_request_from_json,
    approval_request_to_json,
    decision_from_json,
    decision_to_json,
)
from .json import (
    UNSET,
    Absent,
    JsonObject,
    JsonValue,
    invalid,
    put,
    put_some,
    read_choice,
    read_int,
    read_json,
    read_object,
    read_optional_str,
    read_str,
    read_value,
)
from .run_state import SerializedRunState, run_state_from_json, run_state_to_json
from .serializable_error import (
    SerializableError,
    serializable_error_from_json,
    serializable_error_to_json,
)
from .tool_call import (
    ToolCall,
    ToolResult,
    tool_call_from_json,
    tool_call_to_json,
    tool_result_from_json,
    tool_result_to_json,
)
from .usage import Usage, usage_from_json, usage_to_json

StopReason: TypeAlias = Literal["end", "max_steps", "budget", "aborted", "interrupted", "denied"]
"""Why a run finished. A failure ends with `run.error` instead."""

STOP_REASONS: Final[tuple[StopReason, ...]] = get_args(StopReason)


@dataclass(frozen=True, slots=True, kw_only=True)
class RunStarted:
    """`run.started`: the run began, with the agent's name and its model's id."""

    run_id: str
    agent: str
    model: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class StepStarted:
    """`step.started`: a step, numbered from 1, began."""

    step: int


@dataclass(frozen=True, slots=True, kw_only=True)
class TextDelta:
    """`text.delta`: a piece of the reply's text."""

    message_id: str
    delta: str


@dataclass(frozen=True, slots=True, kw_only=True)
class ObjectDelta:
    """`object.delta`: the partial value of a structured answer being streamed."""

    message_id: str
    partial: JsonValue


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCalled:
    """`tool.call`: the model asked for a tool call."""

    call: ToolCall


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolResultReported:
    """`tool.result`: a tool call's result, as the model will receive it."""

    result: ToolResult


@dataclass(frozen=True, slots=True, kw_only=True)
class DecisionMade:
    """`decision`: a hook decided something other than to proceed."""

    hook: HookName
    decision: Decision


@dataclass(frozen=True, slots=True, kw_only=True)
class Interrupted:
    """`interrupt`: the run waits for an outside answer; `state` is what it resumes from."""

    request: ApprovalRequest
    state: SerializedRunState


@dataclass(frozen=True, slots=True, kw_only=True)
class UsageReported:
    """`usage`: the tokens of one model call."""

    usage: Usage


@dataclass(frozen=True, slots=True, kw_only=True)
class RunFinished:
    """`run.finished`: the run ended; `output` is absent (`UNSET`), JSON `null` or a value."""

    stop_reason: StopReason
    output: JsonValue | Absent = UNSET


@dataclass(frozen=True, slots=True, kw_only=True)
class RunFailed:
    """`run.error`: the run failed, with its error as plain data."""

    error: SerializableError


AgentEvent: TypeAlias = (
    RunStarted
    | StepStarted
    | TextDelta
    | ObjectDelta
    | ToolCalled
    | ToolResultReported
    | DecisionMade
    | Interrupted
    | UsageReported
    | RunFinished
    | RunFailed
)
"""An event of a run, matched with `match`. Every variant has a JSON form (`event_to_json`)."""


def event_to_json(event: AgentEvent) -> JsonObject:
    """Return the reference's JSON form of an event."""
    match event:
        case RunStarted(run_id=run_id, agent=agent, model=model):
            value: JsonObject = {"type": "run.started", "runId": run_id, "agent": agent}
            put_some(value, "model", model)
            return value
        case StepStarted(step=step):
            return {"type": "step.started", "step": step}
        case TextDelta(message_id=message_id, delta=delta):
            return {"type": "text.delta", "messageId": message_id, "delta": delta}
        case ObjectDelta(message_id=message_id, partial=partial):
            return {"type": "object.delta", "messageId": message_id, "partial": partial}
        case ToolCalled(call=call):
            return {"type": "tool.call", "call": tool_call_to_json(call)}
        case ToolResultReported(result=result):
            return {"type": "tool.result", "result": tool_result_to_json(result)}
        case DecisionMade(hook=hook, decision=decision):
            return {"type": "decision", "hook": hook, "decision": decision_to_json(decision)}
        case Interrupted(request=request, state=state):
            return {
                "type": "interrupt",
                "request": approval_request_to_json(request),
                "state": run_state_to_json(state),
            }
        case UsageReported(usage=usage):
            return {"type": "usage", "usage": usage_to_json(usage)}
        case RunFinished(stop_reason=stop_reason, output=output):
            finished: JsonObject = {"type": "run.finished", "stopReason": stop_reason}
            put(finished, "output", output)
            return finished
        case RunFailed(error=error):
            return {"type": "run.error", "error": serializable_error_to_json(error)}


def event_from_json(value: JsonValue) -> AgentEvent:
    """Read an event; an unknown type or a malformed event raises `LugosError` `wire_invalid`."""
    item = read_object(value, "event")
    kind = item.get("type")
    where = f"event {kind}"
    if kind == "run.started":
        return RunStarted(
            run_id=read_str(item, "runId", where),
            agent=read_str(item, "agent", where),
            model=read_optional_str(item, "model", where),
        )
    if kind == "step.started":
        return StepStarted(step=read_int(item, "step", where))
    if kind == "text.delta":
        return TextDelta(
            message_id=read_str(item, "messageId", where), delta=read_str(item, "delta", where)
        )
    if kind == "object.delta":
        return ObjectDelta(
            message_id=read_str(item, "messageId", where),
            partial=read_value(item, "partial", where),
        )
    if kind == "tool.call":
        return ToolCalled(call=tool_call_from_json(item.get("call"), f"{where}.call"))
    if kind == "tool.result":
        return ToolResultReported(
            result=tool_result_from_json(item.get("result"), f"{where}.result")
        )
    if kind == "decision":
        return DecisionMade(
            hook=read_choice(item.get("hook"), HOOK_NAMES, f"{where}.hook"),
            decision=decision_from_json(item.get("decision"), f"{where}.decision"),
        )
    if kind == "interrupt":
        return Interrupted(
            request=approval_request_from_json(item.get("request"), f"{where}.request"),
            state=run_state_from_json(item.get("state"), f"{where}.state"),
        )
    if kind == "usage":
        return UsageReported(usage=usage_from_json(item.get("usage"), f"{where}.usage"))
    if kind == "run.finished":
        return RunFinished(
            stop_reason=read_choice(item.get("stopReason"), STOP_REASONS, f"{where}.stopReason"),
            output=read_json(item, "output"),
        )
    if kind == "run.error":
        return RunFailed(error=serializable_error_from_json(item.get("error"), f"{where}.error"))
    raise invalid(f"event type {kind!r}", "a known event type")
