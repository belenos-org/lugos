# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The events of a run: the single source of truth of what it did."""

from dataclasses import dataclass
from typing import Literal, TypeAlias, get_args

from .json import UNSET, Absent, JsonValue, invalid, read_int, read_object, read_str
from .usage import Usage, usage_from_json, usage_to_json

StopReason: TypeAlias = Literal["end", "max_steps", "budget", "aborted", "interrupted", "denied"]
"""Why a run finished. A failure ends with `run.error` instead."""


@dataclass(frozen=True, slots=True, kw_only=True)
class RunStarted:
    """`run.started`: the run began, with the agent's name and its model's id."""

    run_id: str
    agent: str
    model: str | Absent = UNSET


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
class UsageReported:
    """`usage`: the tokens of one model call."""

    usage: Usage


@dataclass(frozen=True, slots=True, kw_only=True)
class RunFinished:
    """`run.finished`: the run ended; `output` is absent (`UNSET`), JSON `null` or a value."""

    stop_reason: StopReason
    output: JsonValue | Absent = UNSET


AgentEvent: TypeAlias = RunStarted | StepStarted | TextDelta | UsageReported | RunFinished
"""An event of a run, matched with `match`. Every variant has a JSON form (`event_to_json`)."""


def event_to_json(event: AgentEvent) -> dict[str, JsonValue]:
    """Return the reference's JSON form of an event."""
    match event:
        case RunStarted(run_id=run_id, agent=agent, model=model):
            value: dict[str, JsonValue] = {"type": "run.started", "runId": run_id, "agent": agent}
            if model is not UNSET:
                value["model"] = model
            return value
        case StepStarted(step=step):
            return {"type": "step.started", "step": step}
        case TextDelta(message_id=message_id, delta=delta):
            return {"type": "text.delta", "messageId": message_id, "delta": delta}
        case UsageReported(usage=usage):
            return {"type": "usage", "usage": usage_to_json(usage)}
        case RunFinished(stop_reason=stop_reason, output=output):
            finished: dict[str, JsonValue] = {"type": "run.finished", "stopReason": stop_reason}
            if output is not UNSET:
                finished["output"] = output
            return finished


def _stop_reason(value: JsonValue) -> StopReason:
    for known in get_args(StopReason):
        if value == known:
            return known
    raise invalid("run.finished.stopReason", "a stop reason")


def event_from_json(value: JsonValue) -> AgentEvent:
    """Read an event; an unknown type or a malformed event raises `LugosError` `wire_invalid`."""
    item = read_object(value, "event")
    kind = item.get("type")
    if kind == "run.started":
        return RunStarted(
            run_id=read_str(item, "runId", "run.started"),
            agent=read_str(item, "agent", "run.started"),
            model=read_str(item, "model", "run.started") if "model" in item else UNSET,
        )
    if kind == "step.started":
        return StepStarted(step=read_int(item, "step", "step.started"))
    if kind == "text.delta":
        return TextDelta(
            message_id=read_str(item, "messageId", "text.delta"),
            delta=read_str(item, "delta", "text.delta"),
        )
    if kind == "usage":
        return UsageReported(usage=usage_from_json(item.get("usage"), "usage.usage"))
    if kind == "run.finished":
        return RunFinished(
            stop_reason=_stop_reason(item.get("stopReason")), output=item.get("output", UNSET)
        )
    raise invalid(f"event type {kind!r}", "a known event type")
