# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Tool calls and their results."""

from dataclasses import dataclass
from typing import Literal, TypeAlias

from .json import JsonObject, JsonValue, read, tag, write

Effect: TypeAlias = Literal["read", "write", "external"]
"""What a tool does to the world."""

ToolResultKind: TypeAlias = Literal["value", "error", "denied"]
"""Whether a tool result is a value, a tool error or a denial."""

ToolErrorCode: TypeAlias = Literal[
    "input_invalid",
    "output_invalid",
    "tool_timeout",
    "tool_failed",
    "unknown_tool",
    "tool_not_offered",
    "denied",
    "tool_outcome_unknown",
]
"""The code of a tool error."""


@tag("type", "tool-call")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCall:
    """One request by the model to run a tool. `input` is the JSON text the model sent, unmodified.

    In an assistant message and in a model stream, a `ToolCall` is the `tool-call` part.
    """

    call_id: str
    name: str
    input: str


@tag("type", "tool-result")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolResult:
    """The answer to one tool call: a value, an error or a denial. Always untrusted content.

    For `error` and `denied`, `output` is a tool error `{code, message}` sent back to the model. In
    a tool message, a `ToolResult` is the `tool-result` part.
    """

    call_id: str
    name: str
    kind: ToolResultKind
    output: JsonValue


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolError:
    """What a tool returns to produce a coded error result `{code, message}` without raising.

    Only an instance of this class is one: a plain mapping with the same keys is a value.
    """

    code: ToolErrorCode
    message: str


def tool_call_to_json(call: ToolCall) -> JsonObject:
    """Return the reference's JSON form of a tool call."""
    return write(ToolCall, call)


def tool_call_from_json(value: JsonValue, where: str = "tool call") -> ToolCall:
    """Read a tool call."""
    return read(ToolCall, value, where)


def tool_result_to_json(result: ToolResult) -> JsonObject:
    """Return the reference's JSON form of a tool result."""
    return write(ToolResult, result)


def tool_result_from_json(value: JsonValue, where: str = "tool result") -> ToolResult:
    """Read a tool result."""
    return read(ToolResult, value, where)
