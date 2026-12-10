# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A `ModelRequest` as a chat-completions request body."""

from typing import Literal, TypeAlias

from lugos.core import (
    AssistantMessage,
    ContentPart,
    ImagePart,
    JsonFormat,
    JsonValue,
    LugosConfigError,
    Message,
    ModelRequest,
    SystemMessage,
    TextPart,
    ToolCall,
    ToolChoice,
    UserMessage,
    json_text,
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


def output_text(output: JsonValue) -> str:
    """Return a tool result's output as text: a string as it is, any other value as JSON."""
    return output if isinstance(output, str) else json_text(output)


def part_text(part: ContentPart) -> str:
    """Return the text of a user part.

    Until the mappings of images and files (M21 T5), a media part is refused, never dropped.
    """
    if isinstance(part, TextPart):
        return part.text
    kind = "image" if isinstance(part, ImagePart) else "file"
    raise LugosConfigError(f"this provider maps no {kind} part yet")


def _user_content(parts: tuple[ContentPart, ...]) -> JsonValue:
    """One text part as a plain string, several as an array of text content parts."""
    if len(parts) == 1:
        return part_text(parts[0])
    return [{"type": "text", "text": part_text(part)} for part in parts]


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
