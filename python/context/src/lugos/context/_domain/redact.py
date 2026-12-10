# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Redaction (ADR 0016, section 9).

The caller's function is applied to the untrusted texts of a model request, string leaf by string
leaf. System messages, provider data and tool specs are never touched.
"""

import json
from collections.abc import Callable, Sequence
from dataclasses import replace
from typing import Literal, NoReturn

from lugos.core import (
    AssistantMessage,
    ContentPart,
    JsonValue,
    Message,
    Middleware,
    PrepareContext,
    PreparedRequest,
    TextPart,
    ToolCall,
    ToolMessage,
    UserMessage,
    json_text,
)

RedactWhere = Literal["user", "assistant", "tool.arguments", "tool.result"]
"""Where a text comes from: a user message, an assistant message, a tool call or a tool result."""

Redact = Callable[[str, RedactWhere], str]
"""The caller's redaction: the text with what must not leave the process replaced. Synchronous."""


def _walk(value: JsonValue, redact: Redact, where: RedactWhere) -> JsonValue:
    """Redact each string leaf of `value`; keep object keys, numbers, booleans and None."""
    if isinstance(value, str):
        return redact(value, where)
    if isinstance(value, list):
        return [_walk(item, redact, where) for item in value]
    if isinstance(value, dict):
        return {key: _walk(item, redact, where) for key, item in value.items()}
    return value


def _refuse(constant: str) -> NoReturn:
    """Refuse `NaN` and `Infinity`, which `JSON.parse` does not read."""
    raise ValueError(constant)


def _arguments(input: str, redact: Redact) -> str:
    """Parse, walk and write a tool call's input again; redact it as one text if not JSON."""
    try:
        value: JsonValue = json.loads(input, parse_constant=_refuse)
    except ValueError:
        return redact(input, "tool.arguments")
    return json_text(_walk(value, redact, "tool.arguments"))


def _parts(
    content: tuple[ContentPart, ...], redact: Redact, where: RedactWhere
) -> tuple[ContentPart, ...]:
    """Redact the text parts; a media part cannot be scrubbed: it passes unchanged (ADR 0025 §7)."""
    return tuple(
        replace(part, text=redact(part.text, where)) if isinstance(part, TextPart) else part
        for part in content
    )


def redact_messages(messages: Sequence[Message], redact: Redact) -> list[Message]:
    """Return `messages` with each user, assistant, tool-call and tool-result text redacted.

    The text parts of tool content are redacted as tool results; media parts are kept as they are.
    """
    redacted: list[Message] = []
    for message in messages:
        match message:
            case UserMessage(content=content):
                redacted.append(UserMessage(content=_parts(content, redact, "user")))
            case ToolMessage(content=content):
                results = (
                    replace(
                        r,
                        output=_walk(r.output, redact, "tool.result"),
                        content=r.content and _parts(r.content, redact, "tool.result"),
                    )
                    for r in content
                )
                redacted.append(ToolMessage(content=tuple(results)))
            case AssistantMessage(content=content):
                kept = tuple(
                    replace(part, text=redact(part.text, "assistant"))
                    if isinstance(part, TextPart)
                    else replace(part, input=_arguments(part.input, redact))
                    if isinstance(part, ToolCall)
                    else part
                    for part in content
                )
                redacted.append(AssistantMessage(content=kept))
            case _:
                redacted.append(message)
    return redacted


def redaction(redact: Redact) -> Middleware:
    """Return a middleware whose `prepare_model` redacts each model request. Put it last."""

    def prepare(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
        return replace(request, messages=tuple(redact_messages(request.messages, redact)))

    return Middleware(prepare_model=prepare)
