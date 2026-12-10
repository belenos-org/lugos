# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Tool calls and their results."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, TypeAlias, TypeGuard

from .content import ContentPart
from .json import JsonObject, JsonValue, read, tag, write

Effect: TypeAlias = Literal["read", "write", "external"]
"""What a tool does to the world."""

ToolResultKind: TypeAlias = Literal["value", "error", "denied", "content"]
"""Whether a tool result is a value, a tool error, a denial or tool content."""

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
    """The answer to one tool call: a value, an error, a denial or tool content. Always untrusted.

    For `error` and `denied`, `output` is a tool error `{code, message}` sent back to the model;
    for `content`, `output` is the JSON value and `content` the parts the tool returned, set
    exactly then. In a tool message, a `ToolResult` is the `tool-result` part.
    """

    call_id: str
    name: str
    kind: ToolResultKind
    output: JsonValue
    content: tuple[ContentPart, ...] | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolError:
    """What a tool returns to produce a coded error result `{code, message}` without raising.

    Only an instance of this class is one: a plain mapping with the same keys is a value.
    """

    code: ToolErrorCode
    message: str


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolContent:
    """Tool content as a tool returns it: inline parts and a JSON value; made by `tool_content`.

    Only an instance of this class is one: a plain mapping with the same keys is a value.
    """

    content: tuple[ContentPart, ...]
    output: JsonValue = None


def tool_content(content: Sequence[ContentPart], output: JsonValue = None) -> ToolContent:
    """Return what a tool returns to give the model text, images or PDFs besides its `output`.

    Its parts are inline only: a `url` part, a faulty part or tool content from the end tool gives
    a `tool_failed` result.
    """
    return ToolContent(content=tuple(content), output=output)


def is_tool_content(value: object) -> TypeGuard[ToolContent]:
    """Tell whether `value` is tool content that `tool_content` made."""
    return isinstance(value, ToolContent)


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
