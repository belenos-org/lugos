# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The serialized state of a run, from which it resumes or recovers."""

from dataclasses import dataclass, field
from typing import Literal, TypeAlias

from .content import RunInput
from .decision import ApprovalRequest
from .json import UNSET, Absent, JsonObject, JsonValue, read, write
from .messages import Message
from .tool_call import ToolCall, ToolResult
from .usage import Usage

CheckpointPoint: TypeAlias = Literal["created", "model", "reply"]
"""The save points that write a checkpoint: a run's first state, before a model call, a reply."""


@dataclass(frozen=True, slots=True, kw_only=True)
class ConversationExchange:
    """One finished run of a conversation: its input, a text or parts, and its decided output."""

    run_id: str
    input: RunInput
    output: JsonValue


@dataclass(frozen=True, slots=True, kw_only=True)
class ConversationRef:
    """The conversation a run belongs to, and the run's input, appended when it ends."""

    id: str
    input: RunInput


@dataclass(frozen=True, slots=True, kw_only=True)
class SerializedRunState:
    """The versioned, JSON-safe projection of a run, at `version` 1.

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
    end_output: JsonValue | Absent = field(default=UNSET, metadata={"wrap": "value"})
    conversation: ConversationRef | None = None
    saved: CheckpointPoint | None = field(default=None, metadata={"wrap": "point"})
    version: Literal[1] = 1


def run_state_to_json(state: SerializedRunState) -> JsonObject:
    """Return the reference's JSON form of a serialized run state."""
    return write(SerializedRunState, state)


def run_state_from_json(value: JsonValue, where: str = "state") -> SerializedRunState:
    """Read a serialized run state; a `version` other than 1 raises `LugosError` `wire_invalid`."""
    return read(SerializedRunState, value, where)
