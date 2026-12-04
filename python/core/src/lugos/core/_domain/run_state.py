# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The serialized state of a run, from which it resumes or recovers."""

from dataclasses import dataclass
from typing import Final, Literal, TypeAlias, get_args

from .decision import ApprovalRequest, approval_request_from_json, approval_request_to_json
from .json import (
    UNSET,
    Absent,
    JsonObject,
    JsonValue,
    Reader,
    invalid,
    optional,
    put_some,
    read_choice,
    read_int,
    read_list,
    read_object,
    read_str,
    read_value,
)
from .messages import Message, message_from_json, message_to_json
from .tool_call import (
    ToolCall,
    ToolResult,
    tool_call_from_json,
    tool_call_to_json,
    tool_result_from_json,
    tool_result_to_json,
)
from .usage import Usage, usage_from_json, usage_to_json

CheckpointPoint: TypeAlias = Literal["created", "model", "reply"]
"""The save points that write a checkpoint: a run's first state, before a model call, a reply."""

CHECKPOINT_POINTS: Final[tuple[CheckpointPoint, ...]] = get_args(CheckpointPoint)


@dataclass(frozen=True, slots=True, kw_only=True)
class ConversationExchange:
    """One finished run of a conversation: its input text and its decided output."""

    run_id: str
    input: str
    output: JsonValue


@dataclass(frozen=True, slots=True, kw_only=True)
class ConversationRef:
    """The conversation a run belongs to, and the run's input text, appended when it ends."""

    id: str
    input: str


@dataclass(frozen=True, slots=True, kw_only=True)
class SerializedRunState:
    """The versioned, JSON-safe projection of a run (`version` 1 on the wire).

    `end_output` is the end tool's value recorded before an interrupt: absent (`UNSET`) or any JSON
    value, `None` included. `saved` is the save point of a checkpoint; an interrupt state has none.
    """

    run_id: str
    agent: str
    messages: tuple[Message, ...]
    step: int
    usage: Usage
    pending_tool_calls: tuple[ToolCall, ...]
    tool_results: tuple[ToolResult, ...]
    approvals: tuple[ApprovalRequest, ...]
    end_output: JsonValue | Absent = UNSET
    conversation: ConversationRef | None = None
    saved: CheckpointPoint | None = None


def run_state_to_json(state: SerializedRunState) -> JsonObject:
    """Return the reference's JSON form of a serialized run state."""
    value: JsonObject = {
        "version": 1,
        "runId": state.run_id,
        "agent": state.agent,
        "messages": [message_to_json(message) for message in state.messages],
        "step": state.step,
        "usage": usage_to_json(state.usage),
        "pendingToolCalls": [tool_call_to_json(call) for call in state.pending_tool_calls],
        "toolResults": [tool_result_to_json(result) for result in state.tool_results],
        "approvals": [approval_request_to_json(request) for request in state.approvals],
    }
    if state.end_output is not UNSET:
        value["endOutput"] = {"value": state.end_output}
    conversation = state.conversation
    put_some(
        value,
        "conversation",
        None if conversation is None else {"id": conversation.id, "input": conversation.input},
    )
    put_some(value, "saved", None if state.saved is None else {"point": state.saved})
    return value


def run_state_from_json(value: JsonValue, where: str = "state") -> SerializedRunState:
    """Read a serialized run state; a `version` other than 1 raises `LugosError` `wire_invalid`."""
    item = read_object(value, where)
    if item.get("version") != 1:
        raise invalid(f"{where}.version", "1")

    def each(key: str) -> list[JsonValue]:
        return read_list(item, key, where)

    return SerializedRunState(
        run_id=read_str(item, "runId", where),
        agent=read_str(item, "agent", where),
        messages=tuple(message_from_json(message) for message in each("messages")),
        step=read_int(item, "step", where),
        usage=usage_from_json(item.get("usage"), f"{where}.usage"),
        pending_tool_calls=tuple(tool_call_from_json(call) for call in each("pendingToolCalls")),
        tool_results=tuple(tool_result_from_json(result) for result in each("toolResults")),
        approvals=tuple(approval_request_from_json(request) for request in each("approvals")),
        end_output=_read_end_output(item, where) if "endOutput" in item else UNSET,
        conversation=optional(item, "conversation", where, _read_conversation),
        saved=optional(item, "saved", where, _read_saved),
    )


def _read_end_output(value: Reader, where: str) -> JsonValue:
    return read_value(read_object(value.get("endOutput"), f"{where}.endOutput"), "value", where)


def _read_conversation(value: Reader, key: str, where: str) -> ConversationRef:
    item = read_object(value.get(key), f"{where}.{key}")
    return ConversationRef(id=read_str(item, "id", where), input=read_str(item, "input", where))


def _read_saved(value: Reader, key: str, where: str) -> CheckpointPoint:
    item = read_object(value.get(key), f"{where}.{key}")
    return read_choice(item.get("point"), CHECKPOINT_POINTS, f"{where}.{key}.point")
