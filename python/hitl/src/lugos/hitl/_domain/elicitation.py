# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""MCP 2026-07-28 form elicitation (ADR 0007, section 4).

The `ask` tool's input, a form schema with exactly MCP's primitive and enum schemas, and the answers
a form accepts.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal, TypeAlias, TypeGuard

from lugos.core import Elicitation, Invalid, Issue, JsonValue, Valid

_Kind: TypeAlias = Literal["string", "number", "integer", "boolean", "single", "multi"]
_Object: TypeAlias = Mapping[str, JsonValue]

_FORMATS = ("email", "uri", "date", "date-time")
_COMMON = ("type", "title", "description", "default")


@dataclass(frozen=True, slots=True)
class _Property:
    kind: _Kind
    schema: _Object
    allowed: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class _Form:
    properties: dict[str, _Property]
    required: tuple[str, ...]


def parse_elicitation(input: JsonValue) -> Valid[Elicitation] | Invalid:
    """Read the `ask` tool's input: MCP's `ElicitRequestFormParams`, and no other key.

    A valid input gives its `message` and `requestedSchema`, without `mode`; anything else gives
    its issues.
    """
    if not _is_object(input):
        return _invalid(["the input must be an object"])
    issues = _extra_keys("the input", input, ("mode", "message", "requestedSchema"))
    if "mode" in input and input["mode"] != "form":
        issues.append('mode must be "form"')
    message = input.get("message")
    if not isinstance(message, str):
        issues.append("message must be a string")
    schema = input.get("requestedSchema")
    form = _parse_form(schema)
    if not isinstance(form, _Form):
        issues.extend(form)
    if issues or not isinstance(message, str) or not isinstance(schema, dict):
        return _invalid(issues)
    return Valid(value=Elicitation(message=message, requested_schema=schema))


def check_elicitation(schema: JsonValue, content: JsonValue) -> tuple[str, ...]:
    """Return the issues of an answer's `content` against a form's `requestedSchema`; none fits.

    `content` holds only the form's properties, every required one, each value of its schema's type
    with no coercion. String lengths count code points; `format` is not checked.
    """
    form = _parse_form(schema)
    if not isinstance(form, _Form):
        return tuple(form)
    if not _is_object(content):
        return ("content must be an object",)
    issues = [f"{key} is required" for key in form.required if key not in content]
    for key, value in content.items():
        found = form.properties.get(key)
        issue = f"{key} is not asked" if found is None else _value_issue(key, found, value)
        if issue is not None:
            issues.append(issue)
    return tuple(issues)


def _invalid(issues: Sequence[str]) -> Invalid:
    return Invalid(issues=tuple(Issue(message=issue) for issue in issues))


def _parse_form(schema: JsonValue | None) -> _Form | list[str]:
    if not _is_object(schema):
        return ["requestedSchema must be an object"]
    issues = _extra_keys("requestedSchema", schema, ("$schema", "type", "properties", "required"))
    if schema.get("type") != "object":
        issues.append('requestedSchema.type must be "object"')
    if not _optional(schema, "$schema", "string"):
        issues.append("requestedSchema.$schema must be a string")
    given = schema.get("properties")
    required = schema.get("required", [])
    if not _is_object(given):
        return [*issues, "requestedSchema.properties is missing"]
    properties: dict[str, _Property] = {}
    for key, value in given.items():
        parsed = _parse_property(key, value)
        if isinstance(parsed, _Property):
            properties[key] = parsed
        else:
            issues.extend(parsed)
    names = tuple(required) if _is_strings(required) else None
    if names is None or any(key not in given for key in names):
        issues.append("requestedSchema.required must name properties")
    if issues or names is None:
        return issues
    return _Form(properties=properties, required=names)


def _parse_property(key: str, schema: JsonValue) -> _Property | list[str]:
    if not _is_object(schema):
        return [f"{key} must be a schema"]
    kind = _kind_of(schema)
    if kind is None:
        return [f"{key} is not an MCP primitive or enum schema"]
    issues = _extra_keys(key, schema, (*_COMMON, *_keywords(kind, schema)))
    if not _optional(schema, "title", "string") or not _optional(schema, "description", "string"):
        issues.append(f"{key}'s title and description must be strings")
    counts = {"string": ("minLength", "maxLength"), "multi": ("minItems", "maxItems")}
    for name in counts.get(kind, ()):
        if not _optional(schema, name, "count"):
            issues.append(f"{key}.{name} must be a count")
    if kind == "string" and "format" in schema and schema["format"] not in _FORMATS:
        issues.append(f"{key}.format must be one of {', '.join(_FORMATS)}")
    if kind in ("number", "integer") and not (
        _optional(schema, "minimum", "number") and _optional(schema, "maximum", "number")
    ):
        issues.append(f"{key}'s minimum and maximum must be numbers")
    allowed = _choices(kind, schema) if kind in ("single", "multi") else ()
    if allowed is None:
        return [*issues, f"{key} must list its choices"]
    found = _Property(kind, schema, allowed)
    if "default" in schema:
        issue = _value_issue(f"{key}.default", found, schema["default"])
        if issue is not None:
            issues.append(issue)
    return issues or found


def _kind_of(schema: _Object) -> _Kind | None:
    match schema.get("type"):
        case "string":
            return "single" if "enum" in schema or "oneOf" in schema else "string"
        case "array":
            return "multi"
        case "number" | "integer" | "boolean" as kind:
            return kind
        case _:
            return None


def _keywords(kind: _Kind, schema: _Object) -> tuple[str, ...]:
    match kind:
        case "string":
            return ("minLength", "maxLength", "format")
        case "number" | "integer":
            return ("minimum", "maximum")
        case "single":
            return ("enum", "enumNames") if "enum" in schema else ("oneOf",)
        case "multi":
            return ("minItems", "maxItems", "items")
        case "boolean":
            return ()


def _choices(kind: _Kind, schema: _Object) -> tuple[str, ...] | None:
    """Return the values a select allows, or None when its choices are malformed."""
    if kind == "single":
        if "enum" not in schema:
            return _titled(schema.get("oneOf"))
        values, names = schema["enum"], schema.get("enumNames")
        if not _is_strings(values) or not values:
            return None
        named = "enumNames" not in schema or (_is_strings(names) and len(names) == len(values))
        return tuple(values) if named else None
    items = schema.get("items")
    if not _is_object(items):
        return None
    if "anyOf" in items:
        return _titled(items["anyOf"]) if len(items) == 1 else None
    values = items.get("enum")
    exact = len(items) == 2 and items.get("type") == "string"
    return tuple(values) if exact and _is_strings(values) and values else None


def _titled(options: JsonValue | None) -> tuple[str, ...] | None:
    """Return the `const` values of titled options `{ const, title }`, or None when malformed."""
    if not isinstance(options, list) or not options:
        return None
    values: list[str] = []
    for option in options:
        if not (_is_object(option) and len(option) == 2):
            return None
        const, title = option.get("const"), option.get("title")
        if not (isinstance(const, str) and isinstance(title, str)):
            return None
        values.append(const)
    return tuple(values)


def _value_issue(key: str, found: _Property, value: JsonValue) -> str | None:
    schema = found.schema
    match found.kind:
        case "string":
            fits = isinstance(value, str) and _within(
                len(value), schema.get("minLength"), schema.get("maxLength")
            )
            return None if fits else f"{key} must be a string within the length bounds"
        case "number" | "integer":
            fits = (
                _is_number(value)
                and (found.kind == "number" or float(value).is_integer())
                and _within(value, schema.get("minimum"), schema.get("maximum"))
            )
            noun = "an integer" if found.kind == "integer" else "a number"
            return None if fits else f"{key} must be {noun} within the bounds"
        case "boolean":
            return None if isinstance(value, bool) else f"{key} must be a boolean"
        case "single":
            fits = isinstance(value, str) and value in found.allowed
            return None if fits else f"{key} must be one of the choices"
        case "multi":
            fits = (
                _is_strings(value)
                and all(item in found.allowed for item in value)
                and len(set(value)) == len(value)
                and _within(len(value), schema.get("minItems"), schema.get("maxItems"))
            )
            return None if fits else f"{key} must list distinct choices within the item bounds"


def _within(size: float, least: JsonValue | None, most: JsonValue | None) -> bool:
    return (not _is_number(least) or size >= least) and (not _is_number(most) or size <= most)


def _optional(schema: _Object, name: str, kind: Literal["string", "number", "count"]) -> bool:
    if name not in schema:
        return True
    value = schema[name]
    if kind == "string":
        return isinstance(value, str)
    if not _is_number(value):
        return False
    return kind == "number" or (float(value).is_integer() and value >= 0)


def _is_number(value: JsonValue | None) -> TypeGuard[int | float]:
    """Tell a finite JSON number; `bool` is not one."""
    if isinstance(value, bool):
        return False
    return isinstance(value, int) or (isinstance(value, float) and math.isfinite(value))


def _is_json(value: JsonValue) -> bool:
    """JSON data with finite numbers only, as `JSON.parse` returns it."""
    if isinstance(value, float):
        return math.isfinite(value)
    if isinstance(value, list):
        return all(_is_json(item) for item in value)
    return not isinstance(value, dict) or _is_object(value)


def _is_object(value: JsonValue | None) -> TypeGuard[_Object]:
    return isinstance(value, dict) and all(_is_json(item) for item in value.values())


def _is_strings(value: JsonValue | None) -> TypeGuard[list[str]]:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def _extra_keys(where: str, value: _Object, allowed: Sequence[str]) -> list[str]:
    return [f"{where} has an unknown key {key}" for key in value if key not in allowed]
