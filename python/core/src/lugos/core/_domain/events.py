# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The events of a run: the single source of truth of what it did."""

from dataclasses import dataclass
from typing import Literal, TypeAlias

from .decision import ApprovalRequest, Decision, HookName
from .json import UNSET, Absent, JsonObject, JsonValue, read_as, tag, write
from .run_state import SerializedRunState
from .serializable_error import SerializableError
from .tool_call import ToolCall, ToolResult
from .usage import Usage

StopReason: TypeAlias = Literal["end", "max_steps", "budget", "aborted", "interrupted", "denied"]
"""Why a run finished. A failure ends with `run.error` instead."""


@tag("type", "run.started")
@dataclass(frozen=True, slots=True, kw_only=True)
class RunStarted:
    """`run.started`: the run began, with the agent's name and its model's id."""

    run_id: str
    agent: str
    model: str | None = None


@tag("type", "step.started")
@dataclass(frozen=True, slots=True, kw_only=True)
class StepStarted:
    """`step.started`: a step, numbered from 1, began."""

    step: int


@tag("type", "text.delta")
@dataclass(frozen=True, slots=True, kw_only=True)
class TextDelta:
    """`text.delta`: a piece of the reply's text."""

    message_id: str
    delta: str


@tag("type", "object.delta")
@dataclass(frozen=True, slots=True, kw_only=True)
class ObjectDelta:
    """`object.delta`: the partial value of a structured answer being streamed."""

    message_id: str
    partial: JsonValue


@tag("type", "tool.call")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCalled:
    """`tool.call`: the model asked for a tool call."""

    call: ToolCall


@tag("type", "tool.result")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolResultReported:
    """`tool.result`: a tool call's result, as the model will receive it."""

    result: ToolResult


@tag("type", "decision")
@dataclass(frozen=True, slots=True, kw_only=True)
class DecisionMade:
    """`decision`: a hook decided something other than to proceed."""

    hook: HookName
    decision: Decision


@tag("type", "interrupt")
@dataclass(frozen=True, slots=True, kw_only=True)
class Interrupted:
    """`interrupt`: the run waits for an outside answer; `state` is what it resumes from."""

    request: ApprovalRequest
    state: SerializedRunState


@tag("type", "usage")
@dataclass(frozen=True, slots=True, kw_only=True)
class UsageReported:
    """`usage`: the tokens of one model call."""

    usage: Usage


@tag("type", "run.finished")
@dataclass(frozen=True, slots=True, kw_only=True)
class RunFinished:
    """`run.finished`: the run ended; `output` is absent (`UNSET`), JSON `null` or a value."""

    stop_reason: StopReason
    output: JsonValue | Absent = UNSET


@tag("type", "run.error")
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
    return write(AgentEvent, event)


def event_from_json(value: JsonValue) -> AgentEvent:
    """Read an event; an unknown type or a malformed event raises `LugosError` `wire_invalid`."""
    event = read_as(AgentEvent, value, "event")
    assert isinstance(event, AgentEvent)
    return event
