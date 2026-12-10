# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The supported A2UI v1.0 common types and the implicit component properties.

They are written in the schema subset the validator understands (ADR 0006, section 6); anything
else is refused.
"""

import re

from lugos.core import JsonSchema, JsonValue

COMMON_REF = re.compile(r"^(?:[^#]*/)?common_types\.json#/\$defs/([^/]+)$")
"""A reference to a common type, by its name in `common_types.json`."""
LOCAL_REF = re.compile(r"^#/\$defs/([^/]+)$")
"""A reference into the catalogue's own `$defs`."""


def ref_name(pattern: re.Pattern[str], ref: str) -> str | None:
    """Return the name a reference names under `pattern`, or None."""
    found = pattern.fullmatch(ref)
    return None if found is None else found[1]


def closed(properties: JsonSchema, *required: JsonValue) -> JsonSchema:
    """Return a closed object schema."""
    return {
        "type": "object",
        "properties": properties,
        "required": list(required),
        "additionalProperties": False,
    }


_STRING: JsonSchema = {"type": "string"}
_BOOLEAN: JsonSchema = {"type": "boolean"}
_BINDING = closed({"@path": _STRING}, "@path")
_DYNAMIC_STRING: JsonSchema = {"oneOf": [_STRING, _BINDING]}
_CONTEXT: JsonSchema = {
    "additionalProperties": {"oneOf": [_STRING, {"type": "number"}, _BOOLEAN, _BINDING]}
}
_EVENT = closed({"name": _STRING, "userMessage": _DYNAMIC_STRING, "context": _CONTEXT}, "name")

COMMON_TYPES: dict[str, JsonSchema] = {
    "ComponentId": _STRING,
    "ChildList": {"type": "array", "items": {"$ref": "common_types.json#/$defs/ComponentId"}},
    "DataBinding": _BINDING,
    "DynamicString": _DYNAMIC_STRING,
    "Action": closed({"event": _EVENT}, "event"),
}
"""The supported common types. A value checked as a `ComponentId` references a child."""

IMPLICIT_PROPERTIES: JsonSchema = {
    "id": _STRING,
    "@accessibility": closed(
        {
            "label": _DYNAMIC_STRING,
            "description": _DYNAMIC_STRING,
            "live": {"enum": ["off", "polite", "assertive"]},
            "hidden": {"oneOf": [_BOOLEAN, _BINDING]},
        }
    ),
    "@metadata": closed({"extensions": {"type": "object"}}),
}
"""What every component may hold besides its catalogue's properties (`ComponentCommon`)."""


def envelope(catalog_id: str) -> JsonSchema:
    """Return the schema of a tool output `{ a2ui_operations }`: one `createSurface`, no more."""
    surface: JsonSchema = {
        "surfaceId": _STRING,
        "catalogId": {"const": catalog_id},
        "components": {"type": "array"},
    }
    create = closed({**surface, "dataModel": {"type": "object"}}, *surface)
    message = closed(
        {"version": {"const": "1.0"}, "createSurface": create}, "version", "createSurface"
    )
    return closed({"a2ui_operations": {"type": "array", "items": message}}, "a2ui_operations")
