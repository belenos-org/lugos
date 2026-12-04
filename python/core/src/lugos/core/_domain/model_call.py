# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What one model call sends and what its stream yields."""

from dataclasses import dataclass
from typing import Literal, TypeAlias, get_args

from .json import UNSET, Absent, JsonValue, invalid, read_object, read_str
from .messages import Message
from .usage import ReportedUsage, reported_usage_from_json, reported_usage_to_json

UnifiedFinishReason: TypeAlias = Literal[
    "stop", "length", "content-filter", "tool-calls", "error", "interrupted", "other"
]


@dataclass(frozen=True, slots=True, kw_only=True)
class ModelRequest:
    """What one model call sends to a `ModelPort`."""

    messages: tuple[Message, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class FinishReason:
    """Why a model stream finished, unified across providers, with the provider's own word."""

    unified: UnifiedFinishReason
    raw: str | Absent = UNSET


@dataclass(frozen=True, slots=True, kw_only=True)
class TextDeltaPart:
    """A piece of the reply's text."""

    delta: str


@dataclass(frozen=True, slots=True, kw_only=True)
class FinishPart:
    """The end of a completed stream, with the usage the provider reported, if any."""

    finish_reason: FinishReason
    usage: ReportedUsage | Absent = UNSET


ModelStreamPart: TypeAlias = TextDeltaPart | FinishPart
"""One part of a model stream. A completed stream ends with exactly one `finish`."""


def stream_part_to_json(part: ModelStreamPart) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a stream part."""
    match part:
        case TextDeltaPart(delta=delta):
            return {"type": "text-delta", "delta": delta}
        case FinishPart(finish_reason=reason, usage=usage):
            finish: dict[str, JsonValue] = {"unified": reason.unified}
            if reason.raw is not UNSET:
                finish["raw"] = reason.raw
            value: dict[str, JsonValue] = {"type": "finish", "finishReason": finish}
            if usage is not UNSET:
                value["usage"] = reported_usage_to_json(usage)
            return value


def stream_part_from_json(value: JsonValue) -> ModelStreamPart:
    """Read a stream part; an unknown or malformed part raises `LugosError` `wire_invalid`."""
    item = read_object(value, "stream part")
    kind = item.get("type")
    if kind == "text-delta":
        return TextDeltaPart(delta=read_str(item, "delta", "text-delta"))
    if kind == "finish":
        reason = read_object(item.get("finishReason"), "finish.finishReason")
        unified = reason.get("unified")
        for known in get_args(UnifiedFinishReason):
            if unified == known:
                raw = read_str(reason, "raw", "finish.finishReason") if "raw" in reason else UNSET
                usage = item.get("usage", UNSET)
                return FinishPart(
                    finish_reason=FinishReason(unified=known, raw=raw),
                    usage=usage
                    if usage is UNSET
                    else reported_usage_from_json(usage, "finish.usage"),
                )
        raise invalid("finish.finishReason.unified", "a unified finish reason")
    raise invalid(f"stream part type {kind!r}", "a known stream part type")
