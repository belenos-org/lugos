# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A `ModelRequest` as a Messages API request body, version 2026-10-21.

The system messages are joined into `system`, tool results go as `tool_result` blocks in a user
message, and thinking blocks are sent back from this format's own provider data. No `temperature`,
which this version refuses, and no `seed`, which it has no field for.
"""

import json
from collections.abc import Mapping

from lugos.core import (
    AssistantMessage,
    ContentPart,
    ImagePart,
    JsonFormat,
    JsonValue,
    Message,
    ModelRequest,
    SystemMessage,
    TextPart,
    ToolCall,
    ToolChoice,
    ToolResult,
    UserMessage,
)

from .placement import with_provider_data
from .request import JsonObject, output_text

MESSAGES_VERSION = "2026-10-21"
"""The API version this mapping speaks, sent as `anthropic-version`."""

MESSAGES_RESERVED = frozenset(
    {
        "model",
        "system",
        "messages",
        "tools",
        "tool_choice",
        "output_config.format",
        "max_tokens",
        "stream",
        "temperature",
        "top_p",
        "top_k",
    }
)
"""The fields a Messages model call sets or depends on: the caller's `body` may not set them."""


def _input_of(text: str) -> JsonValue:
    """Return a tool call's input as an object: its JSON text parsed, or `{}` for anything else."""
    try:
        value: JsonValue = json.loads(text)
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def _thinking_of(item: Mapping[str, JsonValue]) -> JsonValue:
    """Return a thinking or redacted thinking block as it came; None for another shape."""
    return dict(item) if item.get("type") in ("thinking", "redacted_thinking") else None


def _block(part: ContentPart) -> JsonValue:
    """Return a user or tool content part as a block: an image, or a PDF titled by its name."""
    if isinstance(part, TextPart):
        return {"type": "text", "text": part.text}
    source: JsonObject = (
        {"type": "base64", "media_type": part.media_type, "data": part.data}
        if part.data is not None
        else {"type": "url", "url": str(part.url)}
    )
    if isinstance(part, ImagePart):
        return {"type": "image", "source": source}
    titled: JsonObject = {} if part.filename is None else {"title": part.filename}
    return {"type": "document", "source": source, **titled}


def _content_of(result: ToolResult) -> JsonValue:
    """Return a tool result's content: its text, or for tool content a text block then each part."""
    text = output_text(result.output)
    if result.content is None:
        return text
    return [{"type": "text", "text": text}, *map(_block, result.content)]


def _messages_of(message: Message, source: str) -> list[JsonValue]:
    match message:
        case SystemMessage():
            return []
        case UserMessage():
            blocks: list[JsonValue] = [_block(part) for part in message.content]
            return [{"role": "user", "content": blocks}]
        case AssistantMessage():
            text = "".join(part.text for part in message.content if isinstance(part, TextPart))
            calls: list[JsonValue] = [
                {
                    "type": "tool_use",
                    "id": part.call_id,
                    "name": part.name,
                    "input": _input_of(part.input),
                }
                for part in message.content
                if isinstance(part, ToolCall)
            ]
            said: list[JsonValue] = [] if text == "" else [{"type": "text", "text": text}]
            content = with_provider_data(message, source, said, calls, _thinking_of)
            return [{"role": "assistant", "content": content}] if content else []
        case _:
            results: list[JsonValue] = []
            for result in message.content:
                block: JsonObject = {
                    "type": "tool_result",
                    "tool_use_id": result.call_id,
                    "content": _content_of(result),
                }
                results.append({**block, "is_error": True} if result.kind == "error" else block)
            return [{"role": "user", "content": results}]


def _tool_choice_of(choice: ToolChoice) -> JsonValue:
    if not isinstance(choice, str):
        return {"type": "tool", "name": choice.name}
    return {"type": "any" if choice == "required" else choice}


def messages_body(model_id: str, request: ModelRequest, source: str, max_tokens: int) -> JsonObject:
    """Return the streamed body for `model_id`, sending back the provider data of `source` only.

    `max_tokens` is `max_tokens`, or the request's `max_output_tokens` when smaller.
    """
    system: list[JsonValue] = [
        {"type": "text", "text": message.content}
        for message in request.messages
        if isinstance(message, SystemMessage)
    ]
    body: JsonObject = {"model": model_id}
    if system:
        body["system"] = system
    body["messages"] = [item for each in request.messages for item in _messages_of(each, source)]
    if request.tools:
        body["tools"] = [
            {"name": tool.name, "description": tool.description, "input_schema": tool.input_schema}
            for tool in request.tools
        ]
        body["tool_choice"] = _tool_choice_of(request.tool_choice)
    if isinstance(request.response_format, JsonFormat):
        schema = request.response_format.schema
        body["output_config"] = {"format": {"type": "json_schema", "schema": schema}}
    limit = request.max_output_tokens
    body["max_tokens"] = max_tokens if limit is None else min(max_tokens, limit)
    body["stream"] = True
    return body
