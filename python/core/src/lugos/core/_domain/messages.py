# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The messages of a model request, and their parts."""

from dataclasses import dataclass
from typing import TypeAlias, TypeVar

from .json import (
    JsonObject,
    JsonValue,
    Reader,
    invalid,
    read_list,
    read_object,
    read_str,
    read_value,
)
from .tool_call import (
    ToolCall,
    ToolResult,
    tool_call_from_json,
    tool_call_to_json,
    tool_result_from_json,
    tool_result_to_json,
)


@dataclass(frozen=True, slots=True, kw_only=True)
class TextPart:
    """A part of a message holding text."""

    text: str


@dataclass(frozen=True, slots=True, kw_only=True)
class ProviderDataPart:
    """State a model returned for its next model call, from the adapter `source`; never read."""

    source: str
    data: JsonValue


ToolCallPart: TypeAlias = ToolCall
"""The `tool-call` part of an assistant message: the tool call itself."""

ToolResultPart: TypeAlias = ToolResult
"""The `tool-result` part of a tool message: the tool result itself."""

MessagePart: TypeAlias = TextPart | ProviderDataPart | ToolCall | ToolResult
"""Any part of a message."""


@dataclass(frozen=True, slots=True, kw_only=True)
class SystemMessage:
    """Trusted instructions. Untrusted content never goes here."""

    content: str


@dataclass(frozen=True, slots=True, kw_only=True)
class UserMessage:
    """What the user wrote: untrusted content."""

    content: tuple[TextPart, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class AssistantMessage:
    """A model's reply: provider data first, then its text and its tool calls."""

    content: tuple[ProviderDataPart | TextPart | ToolCall, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolMessage:
    """The results of tool calls: untrusted content."""

    content: tuple[ToolResult, ...]


Message: TypeAlias = SystemMessage | UserMessage | AssistantMessage | ToolMessage
"""A message of a model request."""

_P = TypeVar("_P")


def part_to_json(part: MessagePart) -> JsonObject:
    """Return the reference's JSON form of a message part, with its `type`."""
    match part:
        case TextPart(text=text):
            return {"type": "text", "text": text}
        case ProviderDataPart(source=source, data=data):
            return {"type": "provider-data", "source": source, "data": data}
        case ToolCall():
            return {"type": "tool-call", **tool_call_to_json(part)}
        case ToolResult():
            return {"type": "tool-result", **tool_result_to_json(part)}


def provider_data_from_json(item: Reader, where: str) -> ProviderDataPart:
    """Read a provider-data part from its JSON object."""
    return ProviderDataPart(
        source=read_str(item, "source", where), data=read_value(item, "data", where)
    )


def part_from_json(value: JsonValue, where: str = "part") -> MessagePart:
    """Read a message part of any type."""
    item = read_object(value, where)
    kind = item.get("type")
    if kind == "text":
        return TextPart(text=read_str(item, "text", where))
    if kind == "provider-data":
        return provider_data_from_json(item, where)
    if kind == "tool-call":
        return tool_call_from_json(value, where)
    if kind == "tool-result":
        return tool_result_from_json(value, where)
    raise invalid(f"{where}.type", "text, provider-data, tool-call or tool-result")


def message_to_json(message: Message) -> JsonObject:
    """Return the reference's JSON form of a message, with its `role`."""
    match message:
        case SystemMessage(content=content):
            return {"role": "system", "content": content}
        case UserMessage(content=parts):
            return _with_parts("user", parts)
        case AssistantMessage(content=parts):
            return _with_parts("assistant", parts)
        case ToolMessage(content=parts):
            return _with_parts("tool", parts)


def _with_parts(role: str, parts: tuple[MessagePart, ...]) -> JsonObject:
    return {"role": role, "content": [part_to_json(part) for part in parts]}


def message_from_json(value: JsonValue, where: str = "message") -> Message:
    """Read a message; a part its role does not hold raises `LugosError` `wire_invalid`."""
    item = read_object(value, where)
    role = item.get("role")
    if role == "system":
        return SystemMessage(content=read_str(item, "content", where))
    parts = [part_from_json(part, f"{where}.content") for part in read_list(item, "content", where)]
    if role == "user":
        return UserMessage(content=tuple(_only(parts, (TextPart,), where)))
    if role == "assistant":
        return AssistantMessage(
            content=tuple(_only(parts, (ProviderDataPart, TextPart, ToolCall), where))
        )
    if role == "tool":
        return ToolMessage(content=tuple(_only(parts, (ToolResult,), where)))
    raise invalid(f"{where}.role", "system, user, assistant or tool")


def _only(parts: list[MessagePart], kinds: tuple[type[_P], ...], where: str) -> list[_P]:
    kept = [part for part in parts if isinstance(part, kinds)]
    if len(kept) != len(parts):
        raise invalid(f"{where}.content", "parts its role holds")
    return kept
