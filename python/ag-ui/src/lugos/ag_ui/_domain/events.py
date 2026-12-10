# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The AG-UI 1.0 events lugos emits, written by hand (ADR 0024, section 3).

Each is a frozen dataclass whose JSON form is the protocol's: its `type` first, then its fields in
camelCase, in declaration order. An absent field is left out, never written `null` (the official
`null-omission.json`): a field is omitted when it holds `UNSET`, or `None` as its default. A value
the protocol keeps as JSON (`result`, `value`, `content`, `metadata`) is written as it is, nulls
inside included.
"""

import dataclasses
from collections.abc import Mapping
from dataclasses import dataclass
from typing import ClassVar, Literal, TypeAlias, TypeGuard

from lugos.core import UNSET, Absent, JsonSchema, JsonValue

JsonObject: TypeAlias = Mapping[str, JsonValue]


@dataclass(frozen=True, slots=True, kw_only=True)
class TokenUsage:
    """The token counts of a run, which AG-UI lists per provider and model."""

    input_tokens: int
    output_tokens: int


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiInterrupt:
    """Something a run needs from outside before it goes on; `id` is the lugos `request_id`."""

    id: str
    reason: str
    message: str | None = None
    tool_call_id: str | None = None
    response_schema: JsonSchema | None = None
    expires_at: str | None = None
    metadata: JsonObject | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class RunFinishedOutcome:
    """Why a run ended: `success`, `cancelled`, or `interrupt` with the interrupts it waits on."""

    type: Literal["success", "interrupt", "cancelled"]
    interrupts: tuple[AguiInterrupt, ...] | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class RunStartedEvent:
    """`RUN_STARTED`: the client's thread and run ids, and the protocol version."""

    TYPE: ClassVar[str] = "RUN_STARTED"
    thread_id: str
    run_id: str
    protocol_version: str | None = None
    metadata: JsonObject | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class RunFinishedEvent:
    """`RUN_FINISHED`: a run that did not fail; `result` is absent (`UNSET`) or any JSON value."""

    TYPE: ClassVar[str] = "RUN_FINISHED"
    thread_id: str
    run_id: str
    outcome: RunFinishedOutcome | None = None
    result: JsonValue | Absent = UNSET
    usage: tuple[TokenUsage, ...] | None = None
    metadata: JsonObject | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class RunErrorEvent:
    """`RUN_ERROR`: a run that failed, with a message for a person and an optional code."""

    TYPE: ClassVar[str] = "RUN_ERROR"
    message: str
    code: str | None = None
    usage: tuple[TokenUsage, ...] | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class StepStartedEvent:
    """`STEP_STARTED`: a step began; lugos names it `step-<n>`."""

    TYPE: ClassVar[str] = "STEP_STARTED"
    step_name: str


@dataclass(frozen=True, slots=True, kw_only=True)
class StepFinishedEvent:
    """`STEP_FINISHED`: the step of that name ended."""

    TYPE: ClassVar[str] = "STEP_FINISHED"
    step_name: str


@dataclass(frozen=True, slots=True, kw_only=True)
class TextMessageStartEvent:
    """`TEXT_MESSAGE_START`: a streamed text message opens."""

    TYPE: ClassVar[str] = "TEXT_MESSAGE_START"
    message_id: str
    role: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class TextMessageContentEvent:
    """`TEXT_MESSAGE_CONTENT`: a piece of the open message's text."""

    TYPE: ClassVar[str] = "TEXT_MESSAGE_CONTENT"
    message_id: str
    delta: str


@dataclass(frozen=True, slots=True, kw_only=True)
class TextMessageEndEvent:
    """`TEXT_MESSAGE_END`: the message closes."""

    TYPE: ClassVar[str] = "TEXT_MESSAGE_END"
    message_id: str


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCallStartEvent:
    """`TOOL_CALL_START`: a tool call, under the text message of its reply when there is one."""

    TYPE: ClassVar[str] = "TOOL_CALL_START"
    tool_call_id: str
    tool_call_name: str
    parent_message_id: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCallArgsEvent:
    """`TOOL_CALL_ARGS`: the tool call's input text."""

    TYPE: ClassVar[str] = "TOOL_CALL_ARGS"
    tool_call_id: str
    delta: str


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCallEndEvent:
    """`TOOL_CALL_END`: the tool call's input is complete."""

    TYPE: ClassVar[str] = "TOOL_CALL_END"
    tool_call_id: str


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCallResultEvent:
    """`TOOL_CALL_RESULT`: the JSON text of what the model receives for the tool call."""

    TYPE: ClassVar[str] = "TOOL_CALL_RESULT"
    message_id: str
    tool_call_id: str
    content: str
    role: Literal["tool"] | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class CustomEvent:
    """`CUSTOM`: an application's own event; lugos sends `lugos.usage` and `lugos.discarded`."""

    TYPE: ClassVar[str] = "CUSTOM"
    name: str
    value: JsonValue


@dataclass(frozen=True, slots=True, kw_only=True)
class ActivitySnapshotEvent:
    """`ACTIVITY_SNAPSHOT`: a piece of interface attached to the run, such as a card."""

    TYPE: ClassVar[str] = "ACTIVITY_SNAPSHOT"
    message_id: str
    activity_type: str
    content: JsonObject
    replace: bool | None = None


AguiEvent: TypeAlias = (
    RunStartedEvent
    | RunFinishedEvent
    | RunErrorEvent
    | StepStartedEvent
    | StepFinishedEvent
    | TextMessageStartEvent
    | TextMessageContentEvent
    | TextMessageEndEvent
    | ToolCallStartEvent
    | ToolCallArgsEvent
    | ToolCallEndEvent
    | ToolCallResultEvent
    | CustomEvent
    | ActivitySnapshotEvent
)
"""An AG-UI event lugos emits, matched with `match`; `agui_event_to_json` writes its JSON form."""


def _camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(word.title() for word in rest)


def _is_sequence(value: object) -> TypeGuard[tuple[object, ...] | list[object]]:
    return isinstance(value, tuple | list)


def _is_mapping(value: object) -> TypeGuard[Mapping[str, object]]:
    return isinstance(value, Mapping)


def _json(value: object) -> JsonValue:
    """Write a field's value: a dataclass as an object of its present fields, the rest as JSON."""
    if dataclasses.is_dataclass(value):
        written: dict[str, JsonValue] = {}
        for field in dataclasses.fields(value):
            each: object = getattr(value, field.name)
            if each is not UNSET and (each is not None or field.default is not None):
                written[_camel(field.name)] = _json(each)
        return written
    if _is_sequence(value):
        return [_json(item) for item in value]
    if _is_mapping(value):
        return {key: _json(item) for key, item in value.items()}
    if value is None or isinstance(value, str | int | float):
        return value
    raise TypeError(f"not JSON data: {value!r}")


def agui_event_to_json(event: AguiEvent) -> dict[str, JsonValue]:
    """Return the event's AG-UI JSON form: `type` first, absent fields left out."""
    written = _json(event)
    assert isinstance(written, dict)
    return {"type": event.TYPE, **written}
