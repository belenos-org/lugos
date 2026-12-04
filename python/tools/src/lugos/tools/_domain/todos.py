# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The todo list (ADR 0016, section 10): its JSON Schema and its validation.

The list is the whole plan at each call; a content is non-empty, a status one of three.
"""

from lugos.core import JsonSchema, JsonValue

from .json import json_text

STATUSES = ("pending", "in_progress", "completed")

TODOS_SCHEMA: JsonSchema = {
    "type": "object",
    "properties": {
        "todos": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "content": {"type": "string", "minLength": 1},
                    "status": {"type": "string", "enum": list(STATUSES)},
                },
                "required": ["content", "status"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["todos"],
    "additionalProperties": False,
}
"""The input the model sees: the whole list."""


def read_todos(input: JsonValue) -> list[JsonValue] | str:
    """Return the validated list, or why the input is not one."""
    todos = input.get("todos") if isinstance(input, dict) else None
    if not isinstance(todos, list):
        return "the input must be an object with a todos array"
    valid: list[JsonValue] = []
    for at, item in enumerate(todos):
        content = item.get("content") if isinstance(item, dict) else None
        if not isinstance(content, str) or content.strip() == "":
            return f"todos[{at}] needs a non-empty content"
        assert isinstance(item, dict)
        status = item.get("status")
        if status not in STATUSES:
            shown = json_text(status) if "status" in item else "undefined"
            return f"todos[{at}].status must be pending, in_progress or completed, not {shown}"
        valid.append({"content": content, "status": status})
    return valid
