# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Tool calls and their results."""

from dataclasses import dataclass
from typing import Final, Literal, TypeAlias, get_args

from .json import JsonObject, JsonValue, read_choice, read_object, read_str, read_value

Effect: TypeAlias = Literal["read", "write", "external"]
"""What a tool does to the world."""

EFFECTS: Final[tuple[Effect, ...]] = get_args(Effect)

ToolResultKind: TypeAlias = Literal["value", "error", "denied"]
"""Whether a tool result is a value, a tool error or a denial."""

RESULT_KINDS: Final[tuple[ToolResultKind, ...]] = get_args(ToolResultKind)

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

TOOL_ERROR_CODES: Final[tuple[ToolErrorCode, ...]] = get_args(ToolErrorCode)


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCall:
    """One request by the model to run a tool. `input` is the JSON text the model sent, unmodified.

    In an assistant message and in a model stream, a `ToolCall` is the `tool-call` part.
    """

    call_id: str
    name: str
    input: str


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


def tool_call_to_json(call: ToolCall) -> JsonObject:
    """Return the reference's JSON form of a tool call."""
    return {"callId": call.call_id, "name": call.name, "input": call.input}


def tool_call_from_json(value: JsonValue, where: str = "tool call") -> ToolCall:
    """Read a tool call."""
    item = read_object(value, where)
    return ToolCall(
        call_id=read_str(item, "callId", where),
        name=read_str(item, "name", where),
        input=read_str(item, "input", where),
    )


def tool_result_to_json(result: ToolResult) -> JsonObject:
    """Return the reference's JSON form of a tool result."""
    return {
        "callId": result.call_id,
        "name": result.name,
        "kind": result.kind,
        "output": result.output,
    }


def tool_result_from_json(value: JsonValue, where: str = "tool result") -> ToolResult:
    """Read a tool result."""
    item = read_object(value, where)
    return ToolResult(
        call_id=read_str(item, "callId", where),
        name=read_str(item, "name", where),
        kind=read_choice(item.get("kind"), RESULT_KINDS, f"{where}.kind"),
        output=read_value(item, "output", where),
    )
