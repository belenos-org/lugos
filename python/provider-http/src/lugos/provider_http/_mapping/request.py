# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A `ModelRequest` as a chat-completions request body."""

from typing import Literal, TypeAlias

from lugos.core import (
    AssistantMessage,
    ContentPart,
    FilePart,
    ImagePart,
    JsonFormat,
    JsonValue,
    Message,
    ModelRequest,
    SystemMessage,
    TextPart,
    ToolCall,
    ToolChoice,
    UserMessage,
    json_text,
)

from .errors import ProviderError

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


def address_of(part: ImagePart | FilePart) -> str:
    """Return a media part's address: its URL, or its bytes as a data URL."""
    return f"data:{part.media_type};base64,{part.data}" if part.data is not None else str(part.url)


def _unsupported(what: str) -> ProviderError:
    """Return the refusal of what this wire format cannot carry, before any request is sent.

    The stream yields it as an `error` part with `request_sent` False, so it is not charged.
    """
    return ProviderError(
        code="mapping_unsupported", status=0, message=f"Chat Completions cannot carry {what}"
    )


def _chat_part(part: ContentPart) -> JsonValue:
    """Return a user part as a chat content part; a file by URL has no form in this format."""
    if isinstance(part, TextPart):
        return {"type": "text", "text": part.text}
    if isinstance(part, ImagePart):
        return {"type": "image_url", "image_url": {"url": address_of(part)}}
    if part.data is None:
        raise _unsupported("a file part by URL")
    named: JsonObject = {} if part.filename is None else {"filename": part.filename}
    return {"type": "file", "file": {**named, "file_data": address_of(part)}}


def _user_content(parts: tuple[ContentPart, ...]) -> JsonValue:
    """One text part as a plain string, any other list as an array of content parts."""
    if len(parts) == 1 and isinstance(parts[0], TextPart):
        return parts[0].text
    return [_chat_part(part) for part in parts]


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
            if any(result.kind == "content" for result in message.content):
                raise _unsupported("tool content: a tool message holds text only")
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
