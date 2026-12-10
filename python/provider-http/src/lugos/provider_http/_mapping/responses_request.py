# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A `ModelRequest` as a stateless Open Responses 2026-04-24 request body.

The whole history goes every step, with `store: false` and no stored item referenced. Reasoning
items come back from this format's own provider data.
"""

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
from .request import JsonObject, address_of, output_text
from .responses_stream import reasoning_item

RESPONSES_RESERVED = frozenset(
    {
        "model",
        "input",
        "tools",
        "tool_choice",
        "text",
        "max_output_tokens",
        "temperature",
        "stream",
        "store",
        "previous_response_id",
        "conversation",
        "background",
    }
)
"""The fields an Open Responses model call sets or depends on: the caller's `body` may not."""


def _input_part(part: ContentPart) -> JsonValue:
    """Return a user or tool content part as an input content item; inline media as data URLs."""
    if isinstance(part, TextPart):
        return {"type": "input_text", "text": part.text}
    if isinstance(part, ImagePart):
        return {"type": "input_image", "image_url": address_of(part)}
    named: JsonObject = {} if part.filename is None else {"filename": part.filename}
    if part.data is None:
        return {"type": "input_file", **named, "file_url": str(part.url)}
    return {"type": "input_file", **named, "file_data": address_of(part)}


def _items_of(message: Message, source: str, reasoning_text: bool) -> list[JsonValue]:
    """Return the input items of one message, in place: tool calls follow the assistant's text."""
    match message:
        case SystemMessage():
            return [{"type": "message", "role": "system", "content": message.content}]
        case UserMessage():
            content: list[JsonValue] = [_input_part(part) for part in message.content]
            return [{"type": "message", "role": "user", "content": content}]
        case AssistantMessage():
            text: list[JsonValue] = [
                {"type": "output_text", "text": part.text}
                for part in message.content
                if isinstance(part, TextPart) and part.text != ""
            ]
            calls: list[JsonValue] = [
                {
                    "type": "function_call",
                    "call_id": part.call_id,
                    "name": part.name,
                    "arguments": part.input,
                }
                for part in message.content
                if isinstance(part, ToolCall)
            ]
            said: list[JsonValue] = (
                [{"type": "message", "role": "assistant", "content": text}] if text else []
            )
            # A reasoning item goes back without its id.
            return with_provider_data(
                message, source, said, calls, lambda item: reasoning_item(item, reasoning_text)
            )
        case _:
            return [
                {
                    "type": "function_call_output",
                    "call_id": result.call_id,
                    "output": _output_of(result),
                }
                for result in message.content
            ]


def _output_of(result: ToolResult) -> JsonValue:
    """Return a tool result's output: its text, or for tool content that text then each part."""
    text = output_text(result.output)
    if result.content is None:
        return text
    return [{"type": "input_text", "text": text}, *map(_input_part, result.content)]


def _tool_choice_of(choice: ToolChoice) -> JsonValue:
    return choice if isinstance(choice, str) else {"type": "function", "name": choice.name}


def responses_body(
    model_id: str, request: ModelRequest, source: str, reasoning_text: bool
) -> JsonObject:
    """Return the streamed body for `model_id`, sending back the provider data of `source` only.

    Options left unset are omitted; `seed` has no field.
    """
    body: JsonObject = {
        "model": model_id,
        "input": [
            item
            for message in request.messages
            for item in _items_of(message, source, reasoning_text)
        ],
    }
    if request.tools:
        body["tools"] = [
            {
                "type": "function",
                "name": tool.name,
                "description": tool.description,
                "parameters": tool.input_schema,
                "strict": False,
            }
            for tool in request.tools
        ]
        body["tool_choice"] = _tool_choice_of(request.tool_choice)
    if isinstance(request.response_format, JsonFormat):
        schema = request.response_format.schema
        body["text"] = {"format": {"type": "json_schema", "name": "output", "schema": schema}}
    # Sent as is, below the standard's minimum of 16 included: the budget lowers it.
    if request.max_output_tokens is not None:
        body["max_output_tokens"] = request.max_output_tokens
    if request.temperature is not None:
        body["temperature"] = request.temperature
    return {**body, "stream": True, "store": False}
