# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What one model call sends and what its stream yields."""

from dataclasses import dataclass
from typing import Final, Literal, TypeAlias, get_args

from .json import (
    JsonObject,
    JsonValue,
    Reader,
    invalid,
    optional,
    put_some,
    read_bool,
    read_choice,
    read_object,
    read_optional_str,
    read_str,
    read_value,
)
from .messages import Message, ProviderDataPart, part_to_json, provider_data_from_json
from .serializable_error import serializable_error_to_json, to_serializable_error
from .tool_call import ToolCall, tool_call_from_json
from .usage import ReportedUsage, reported_usage_from_json, reported_usage_to_json

UnifiedFinishReason: TypeAlias = Literal[
    "stop", "length", "content-filter", "tool-calls", "error", "interrupted", "other"
]
"""Why a model stream finished, unified across providers."""

UNIFIED: Final[tuple[UnifiedFinishReason, ...]] = get_args(UnifiedFinishReason)


@dataclass(frozen=True, slots=True, kw_only=True)
class ModelRequest:
    """What one model call sends to a `ModelPort`."""

    messages: tuple[Message, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class FinishReason:
    """Why a model stream finished, unified across providers, with the provider's own word."""

    unified: UnifiedFinishReason
    raw: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class TextDeltaPart:
    """A piece of the reply's text."""

    delta: str


@dataclass(frozen=True, slots=True, kw_only=True)
class FinishPart:
    """The end of a completed stream, with the usage the provider reported, if any."""

    finish_reason: FinishReason
    usage: ReportedUsage | None = None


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
    """Return the reference's JSON form of a stream part."""
    match part:
        case TextDeltaPart(delta=delta):
            return {"type": "text-delta", "delta": delta}
        case ProviderDataPart() | ToolCall():
            return part_to_json(part)
        case FinishPart(finish_reason=reason, usage=usage):
            finish: JsonObject = {"unified": reason.unified}
            put_some(finish, "raw", reason.raw)
            value: JsonObject = {"type": "finish", "finishReason": finish}
            put_some(value, "usage", None if usage is None else reported_usage_to_json(usage))
            return value
        case ErrorPart(error=error, request_sent=request_sent):
            if isinstance(error, BaseException):
                error = serializable_error_to_json(to_serializable_error(error))
            failed: JsonObject = {"type": "error", "error": error}
            put_some(failed, "requestSent", request_sent)
            return failed


def stream_part_from_json(value: JsonValue) -> ModelStreamPart:
    """Read a stream part; an unknown or malformed part raises `LugosError` `wire_invalid`."""
    item = read_object(value, "stream part")
    kind = item.get("type")
    where = f"stream part {kind}"
    if kind == "text-delta":
        return TextDeltaPart(delta=read_str(item, "delta", where))
    if kind == "provider-data":
        return provider_data_from_json(item, where)
    if kind == "tool-call":
        return tool_call_from_json(value, where)
    if kind == "finish":
        reason = read_object(item.get("finishReason"), f"{where}.finishReason")
        return FinishPart(
            finish_reason=FinishReason(
                unified=read_choice(
                    reason.get("unified"), UNIFIED, f"{where}.finishReason.unified"
                ),
                raw=read_optional_str(reason, "raw", where),
            ),
            usage=optional(item, "usage", where, _read_usage),
        )
    if kind == "error":
        return ErrorPart(
            error=read_value(item, "error", where),
            request_sent=optional(item, "requestSent", where, read_bool),
        )
    raise invalid(f"stream part type {kind!r}", "a known stream part type")


def _read_usage(value: Reader, key: str, where: str) -> ReportedUsage:
    return reported_usage_from_json(value.get(key), f"{where}.{key}")
