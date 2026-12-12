# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What one model call sends and what its stream yields."""

import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, replace
from decimal import Decimal
from typing import Literal, TypeAlias

from .budget import MEDIA_TOKENS
from .content import ContentPart, FilePart, ImagePart
from .json import JsonObject, JsonSchema, JsonValue, read_as, tag, write
from .messages import Message, ProviderDataPart, ToolMessage, UserMessage
from .serializable_error import serializable_error_to_json, to_serializable_error
from .tool_call import ToolCall
from .usage import ReportedUsage

UnifiedFinishReason: TypeAlias = Literal[
    "stop", "length", "content-filter", "tool-calls", "error", "interrupted", "other"
]
"""Why a model stream finished, unified across providers."""


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolSpec:
    """A tool as the model sees it."""

    name: str
    description: str
    input_schema: JsonSchema


@tag("type", "tool")
@dataclass(frozen=True, slots=True, kw_only=True)
class NamedTool:
    """A tool choice that makes the model call the tool `name`."""

    name: str


ToolChoice: TypeAlias = Literal["auto", "none", "required"] | NamedTool
"""Whether the model may, must not or must call a tool, or must call one tool."""


@tag("type", "text")
@dataclass(frozen=True, slots=True, kw_only=True)
class TextFormat:
    """The reply is text."""


@tag("type", "json")
@dataclass(frozen=True, slots=True, kw_only=True)
class JsonFormat:
    """The reply is JSON matching `schema`."""

    schema: JsonSchema


ResponseFormat: TypeAlias = TextFormat | JsonFormat
"""The form of the reply."""


@dataclass(frozen=True, slots=True, kw_only=True)
class ModelRequest:
    """What one model call sends to a `ModelPort`."""

    messages: tuple[Message, ...]
    tools: tuple[ToolSpec, ...] = ()
    tool_choice: ToolChoice = "auto"
    response_format: ResponseFormat = TextFormat()
    max_output_tokens: int | None = None
    temperature: float | None = None
    seed: int | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class PreparedRequest:
    """The part of a model request that a `prepareModel` hook may rewrite."""

    messages: tuple[Message, ...]
    tools: tuple[ToolSpec, ...]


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


def _number(value: float) -> str:
    """Write a double as ECMAScript's Number::toString does (ECMA-262, section 6.1.6.1.20)."""
    if not math.isfinite(value):
        return "null"
    if value == 0:
        return "0"
    _, digit_tuple, exponent = Decimal(repr(abs(value))).normalize().as_tuple()
    digits = "".join(map(str, digit_tuple))
    assert isinstance(exponent, int)
    k, n = len(digits), len(digits) + exponent
    if k <= n <= 21:
        text = digits + "0" * (n - k)
    elif 0 < n <= 21:
        text = f"{digits[:n]}.{digits[n:]}"
    elif -6 < n <= 0:
        text = "0." + "0" * -n + digits
    else:
        mantissa = digits[0] + ("." + digits[1:] if k > 1 else "")
        text = f"{mantissa}e{'+' if n > 0 else '-'}{abs(n - 1)}"
    return ("-" if value < 0 else "") + text


def _double(value: float) -> float:
    """Return the double an ECMAScript number holds: an integer is rounded, or infinite."""
    try:
        return float(value)
    except OverflowError:
        return math.inf if value > 0 else -math.inf


def _is_index(key: str) -> bool:
    """Whether `key` is an array index, which an ECMAScript object orders first."""
    return key.isdigit() and key.isascii() and str(int(key)) == key and int(key) < 2**32 - 1


def json_text(value: JsonValue) -> str:
    """Return the text of `JSON.stringify(value)`.

    It is compact, writes numbers as ECMAScript does (`1`, not `1.0`; `1e-7`; a large integer
    rounded to a double; `null` for a non-finite one), keeps non-ASCII characters as they are,
    escapes lone surrogates and puts the keys that are array indexes first, in ascending order,
    as an ECMAScript object does; the other keys keep their order. Every lugos package writes
    JSON text with it.
    """
    return _text(value, lambda number: _number(_double(number)))


def exact_json_text(value: JsonValue) -> str:
    """Return `json_text(value)`, but with numbers that Python reads back as they are.

    An integer keeps its digits, and a double whose text would read as another integer ends in
    `.0`. For a text that a later process runs, such as the edited input a request holds.
    """
    return _text(value, _exact)


def _exact(value: float) -> str:
    """Write a number that `json.loads` reads back as it is, `null` for a non-finite one."""
    if isinstance(value, int):
        return str(value)
    text = _number(value)
    return f"{text}.0" if abs(value) >= 2**53 and text.lstrip("-").isdigit() else text


def _text(value: JsonValue, number: Callable[[float], str]) -> str:
    """Write JSON text as `json_text` says, its numbers with `number`."""
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    if isinstance(value, (int, float)):
        return number(value)
    if isinstance(value, str):
        text = json.dumps(value, ensure_ascii=False)
        return re.sub("[\ud800-\udfff]", lambda found: f"\\u{ord(found[0]):04x}", text)
    if isinstance(value, list):
        return "[" + ",".join(_text(item, number) for item in value) + "]"
    keys = sorted((key for key in value if _is_index(key)), key=int)
    keys += [key for key in value if not _is_index(key)]
    return "{" + ",".join(f"{_text(key, number)}:{_text(value[key], number)}" for key in keys) + "}"


def json_byte_length(value: JsonValue) -> int:
    """Return the UTF-8 byte length of `value`'s JSON text."""
    return len(json_text(value).encode("utf-8"))


def request_byte_length(request: ModelRequest, *, media_tokens: int = MEDIA_TOKENS) -> int:
    """Return the input-token bound of a model call, counting bytes and media parts.

    It is the UTF-8 byte length of the request's JSON text, where each image or file part counts
    `media_tokens` instead of its base64 `data`; a URL part's own bytes still count. Text stays
    bytes, conservative for byte-level tokenizers; a media part's count is an estimate.
    """
    messages = sum(message_length(message, media_tokens) for message in request.messages)
    return request_bytes(request, messages)


def message_length(message: Message, media_tokens: int) -> int:
    """Return a message's share of the input bound.

    It is its JSON byte length with the `data` of each media part left out, plus `media_tokens`
    for each media part of a user message or of tool content.
    """
    media = 0

    def bare(part: ContentPart) -> ContentPart:
        nonlocal media
        if not isinstance(part, (ImagePart, FilePart)):
            return part
        media += 1
        return replace(part, data=None)

    if isinstance(message, UserMessage):
        message = replace(message, content=tuple(map(bare, message.content)))
    elif isinstance(message, ToolMessage):
        results = tuple(
            replace(each, content=tuple(map(bare, each.content))) if each.content else each
            for each in message.content
        )
        message = replace(message, content=results)
    return json_byte_length(write(Message, message)) + media * media_tokens


def request_bytes(request: ModelRequest, message_bytes: int) -> int:
    """Return `request_byte_length(request)`, given the `message_length` sum of its messages."""
    rest = write(ModelRequest, replace(request, messages=()))
    return json_byte_length(rest) + message_bytes + max(0, len(request.messages) - 1)
