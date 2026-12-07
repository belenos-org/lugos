# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A model request as the reference writes it, for the default cache key (ADR 0021, section 4).

The core's own writer is private, so the request is rebuilt from the public `message_to_json`,
in the reference's field order; an absent field is left out.
"""

from lugos.core import JsonValue, ModelRequest, NamedTool, TextFormat, message_to_json


def request_json(request: ModelRequest) -> JsonValue:
    """Return the request's JSON form: messages, tools, toolChoice, responseFormat, then limits."""
    choice, form = request.tool_choice, request.response_format
    written: dict[str, JsonValue] = {
        "messages": [message_to_json(message) for message in request.messages],
        "tools": [
            {"name": tool.name, "description": tool.description, "inputSchema": tool.input_schema}
            for tool in request.tools
        ],
        "toolChoice": {"type": "tool", "name": choice.name}
        if isinstance(choice, NamedTool)
        else choice,
        "responseFormat": {"type": "text"}
        if isinstance(form, TextFormat)
        else {"type": "json", "schema": form.schema},
    }
    limits = ("maxOutputTokens", request.max_output_tokens), ("temperature", request.temperature)
    for name, value in (*limits, ("seed", request.seed)):
        if value is not None:
            written[name] = value
    return written
