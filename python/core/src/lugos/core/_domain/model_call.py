# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What one model call sends and what its stream yields."""

from dataclasses import dataclass, replace
from typing import Literal, TypeAlias

from .json import JsonObject, JsonValue, read_as, tag, write
from .messages import Message, ProviderDataPart
from .serializable_error import serializable_error_to_json, to_serializable_error
from .tool_call import ToolCall
from .usage import ReportedUsage

UnifiedFinishReason: TypeAlias = Literal[
    "stop", "length", "content-filter", "tool-calls", "error", "interrupted", "other"
]
"""Why a model stream finished, unified across providers."""


@dataclass(frozen=True, slots=True, kw_only=True)
class ModelRequest:
    """What one model call sends to a `ModelPort`."""

    messages: tuple[Message, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class FinishReason:
    """Why a model stream finished, unified across providers, with the provider's own word."""

    unified: UnifiedFinishReason
    raw: str | None = None


@tag("type", "text-delta")
@dataclass(frozen=True, slots=True, kw_only=True)
class TextDeltaPart:
    """A piece of the reply's text."""

    delta: str


@tag("type", "finish")
@dataclass(frozen=True, slots=True, kw_only=True)
class FinishPart:
    """The end of a completed stream, with the usage the provider reported, if any."""

    finish_reason: FinishReason
    usage: ReportedUsage | None = None


@tag("type", "error")
@dataclass(frozen=True, slots=True, kw_only=True)
class ErrorPart:
    """A failed stream: `error` is what the adapter met (JSON data or an exception).

    `request_sent` is False when the request never left, None when the adapter does not say.
    """

    error: "JsonValue | BaseException"
    request_sent: bool | None = None


ModelStreamPart: TypeAlias = ProviderDataPart | TextDeltaPart | ToolCall | FinishPart | ErrorPart
"""One part of a model stream. A completed stream ends with exactly one `finish`."""


def stream_part_to_json(part: ModelStreamPart) -> JsonObject:
    """Return the reference's JSON form of a stream part; an exception is written as its error."""
    if isinstance(part, ErrorPart) and isinstance(part.error, BaseException):
        error = serializable_error_to_json(to_serializable_error(part.error))
        part = replace(part, error=error)
    return write(ModelStreamPart, part)


def stream_part_from_json(value: JsonValue) -> ModelStreamPart:
    """Read a stream part; an unknown or malformed part raises `LugosError` `wire_invalid`."""
    part = read_as(ModelStreamPart, value, "stream part")
    assert isinstance(part, ModelStreamPart)
    return part
