# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A `ModelRequest` as a chat-completions request body."""

import json
import math
import re
from decimal import Decimal
from typing import Literal, TypeAlias

from lugos.core import (
    AssistantMessage,
    JsonFormat,
    JsonValue,
    Message,
    ModelRequest,
    SystemMessage,
    TextPart,
    ToolCall,
    ToolChoice,
    UserMessage,
)

JsonObject: TypeAlias = dict[str, JsonValue]

MaxTokensField: TypeAlias = Literal["max_tokens", "max_completion_tokens"]
"""The request field that carries `max_output_tokens`; endpoints differ on which one they honour."""

CHAT_RESERVED = frozenset(
    {
        "model",
        "messages",
        "stream",
        "stream_options",
        "n",
        "tools",
        "tool_choice",
        "response_format",
        "max_tokens",
        "max_completion_tokens",
        "temperature",
        "seed",
    }
)
"""The fields a chat model call sets or depends on: the caller's `body` may not set them."""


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


def _double(value: int) -> float:
    """Return the double an ECMAScript number holds for an integer: rounded, or infinite."""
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
    rounded to a double), keeps non-ASCII characters as they are, escapes lone surrogates and
    puts the keys that are array indexes first, in ascending order, as an ECMAScript object does.
    """
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    if isinstance(value, (int, float)):
        return _number(value if isinstance(value, float) else _double(value))
    if isinstance(value, str):
        text = json.dumps(value, ensure_ascii=False)
        return re.sub("[\ud800-\udfff]", lambda found: f"\\u{ord(found[0]):04x}", text)
    if isinstance(value, list):
        return "[" + ",".join(json_text(item) for item in value) + "]"
    keys = sorted((key for key in value if _is_index(key)), key=int)
    keys += [key for key in value if not _is_index(key)]
    return "{" + ",".join(f"{json_text(key)}:{json_text(value[key])}" for key in keys) + "}"


def output_text(output: JsonValue) -> str:
    """Return a tool result's output as text: a string as it is, any other value as JSON."""
    return output if isinstance(output, str) else json_text(output)


def _user_content(parts: tuple[TextPart, ...]) -> JsonValue:
    """One text part as a plain string, several as an array of text content parts."""
    if len(parts) == 1:
        return parts[0].text
    return [{"type": "text", "text": part.text} for part in parts]


def _messages_of(message: Message) -> list[JsonValue]:
    match message:
        case SystemMessage():
            return [{"role": "system", "content": message.content}]
        case UserMessage():
            return [{"role": "user", "content": _user_content(message.content)}]
        case AssistantMessage():
            text = "".join(part.text for part in message.content if isinstance(part, TextPart))
            calls: list[JsonValue] = [
                {
                    "id": part.call_id,
                    "type": "function",
                    "function": {"name": part.name, "arguments": part.input},
                }
                for part in message.content
                if isinstance(part, ToolCall)
            ]
            said: JsonObject = {
                "role": "assistant",
                "content": None if text == "" and calls else text,
            }
            return [{**said, "tool_calls": calls} if calls else said]
        case _:
            return [
                {
                    "role": "tool",
                    "tool_call_id": result.call_id,
                    "content": output_text(result.output),
                }
                for result in message.content
            ]


def _tool_choice_of(choice: ToolChoice) -> JsonValue:
    if isinstance(choice, str):
        return choice
    return {"type": "function", "function": {"name": choice.name}}


def chat_body(model_id: str, request: ModelRequest, max_tokens_field: MaxTokensField) -> JsonObject:
    """Return the streamed chat-completions body for `model_id`. Options left unset are omitted."""
    body: JsonObject = {
        "model": model_id,
        "messages": [item for message in request.messages for item in _messages_of(message)],
    }
    if request.tools:
        body["tools"] = [
            {
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.input_schema,
                },
            }
            for tool in request.tools
        ]
        body["tool_choice"] = _tool_choice_of(request.tool_choice)
    if isinstance(request.response_format, JsonFormat):
        schema = request.response_format.schema
        body["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": "output", "schema": schema},
        }
    if request.max_output_tokens is not None:
        body[max_tokens_field] = request.max_output_tokens
    if request.temperature is not None:
        body["temperature"] = request.temperature
    if request.seed is not None:
        body["seed"] = request.seed
    return {**body, "stream": True, "stream_options": {"include_usage": True}}
