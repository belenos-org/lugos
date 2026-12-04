# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The messages of a model request, and their parts."""

from dataclasses import dataclass, field
from typing import TypeAlias

from .json import TAGGED, JsonObject, JsonValue, read_as, tag, write
from .tool_call import ToolCall, ToolResult


@tag("type", "text")
@dataclass(frozen=True, slots=True, kw_only=True)
class TextPart:
    """A part of a message holding text."""

    text: str


@tag("type", "provider-data")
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


@tag("role", "system")
@dataclass(frozen=True, slots=True, kw_only=True)
class SystemMessage:
    """Trusted instructions. Untrusted content never goes here."""

    content: str


@tag("role", "user")
@dataclass(frozen=True, slots=True, kw_only=True)
class UserMessage:
    """What the user wrote: untrusted content."""

    content: tuple[TextPart, ...] = field(metadata=TAGGED)


@tag("role", "assistant")
@dataclass(frozen=True, slots=True, kw_only=True)
class AssistantMessage:
    """A model's reply: provider data first, then its text and its tool calls."""

    content: tuple[ProviderDataPart | TextPart | ToolCall, ...]


@tag("role", "tool")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolMessage:
    """The results of tool calls: untrusted content."""

    content: tuple[ToolResult, ...] = field(metadata=TAGGED)


Message: TypeAlias = SystemMessage | UserMessage | AssistantMessage | ToolMessage
"""A message of a model request."""


def part_to_json(part: MessagePart) -> JsonObject:
    """Return the reference's JSON form of a message part, with its `type`."""
    return write(MessagePart, part)


def part_from_json(value: JsonValue, where: str = "part") -> MessagePart:
    """Read a message part of any type."""
    part = read_as(MessagePart, value, where)
    assert isinstance(part, MessagePart)
    return part


def message_to_json(message: Message) -> JsonObject:
    """Return the reference's JSON form of a message, with its `role`."""
    return write(Message, message)


def message_from_json(value: JsonValue, where: str = "message") -> Message:
    """Read a message; a part its role does not hold raises `LugosError` `wire_invalid`."""
    message = read_as(Message, value, where)
    assert isinstance(message, Message)
    return message
