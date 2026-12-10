# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The pure rules of lugos.mcp.

Which names a listed tool may take (ADR 0010, section 2), which
effect its annotations give it (section 3), which `x-mcp-header` declarations its input schema
may hold (MCP 2026-07-28, SEP-2243), and what its result gives the model.
"""

import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import TypeGuard

from lugos.core import Effect, JsonSchema, JsonValue, LugosConfigError, ToolError


@dataclass(frozen=True, slots=True, kw_only=True)
class McpToolInfo:
    """What the server declares about one of its tools: the caller's options decide on it.

    `name` is the tool's name on the server, without the prefix. `annotations` holds the server's
    hints as it sent them (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`,
    `title`), empty when it declares none: untrusted unless the caller trusts the server.
    """

    name: str
    title: str | None = None
    description: str | None = None
    annotations: Mapping[str, JsonValue] = field(default_factory=dict[str, JsonValue])


_NAME = "^[a-zA-Z0-9_-]{1,64}$"
"""The names a model can call, as MCP's own rule and the providers' agree."""


def check_names(names: Sequence[str]) -> None:
    """Refuse a name outside `_NAME` or shared by two tools: lugos never rewrites a name."""
    seen: set[str] = set()
    for name in names:
        if re.fullmatch(_NAME[1:-1], name, re.ASCII) is None:
            raise LugosConfigError(
                f'MCP tool "{name}" does not match {_NAME}: drop it with include, or change '
                "the prefix"
            )
        if name in seen:
            raise LugosConfigError(f'MCP tool "{name}" is listed twice')
        seen.add(name)


def is_json(value: object) -> TypeGuard[JsonValue]:
    """Whether `value` is JSON data: what JSON text can hold, and nothing else."""
    if value is None or isinstance(value, (bool, int, str)):
        return True
    if isinstance(value, float):
        return math.isfinite(value)
    if _is_list(value):
        return all(is_json(item) for item in value)
    return is_object(value)


def is_object(value: object) -> TypeGuard[dict[str, JsonValue]]:
    """Whether `value` is a JSON object, such as a JSON Schema document or a form's answer."""
    if not _is_dict(value):
        return False
    return all(isinstance(key, str) and is_json(item) for key, item in value.items())


def _is_list(value: object) -> TypeGuard[list[object]]:
    return isinstance(value, list)


def _is_dict(value: object) -> TypeGuard[dict[object, object]]:
    return isinstance(value, dict)


def schema_of(name: str, input_schema: object) -> JsonSchema:
    """Return the listed tool's `inputSchema`, verbatim; refused when it is not a JSON object."""
    if is_object(input_schema):
        return input_schema
    raise LugosConfigError(f'MCP tool "{name}" has an inputSchema that is not JSON')


def effect_of(info: McpToolInfo, trusted: bool, pinned: Effect | None) -> tuple[Effect, bool]:
    """ADR 0010, section 3: the effect and idempotence a tool gets.

    Only a trusted server's hints relax a safeguard; untrusted or absent hints give `external`
    and no idempotence. `pinned`, the caller's `effects` entry, wins.
    """
    hints = info.annotations
    read_only = hints.get("readOnlyHint") is True
    declared: Effect = (
        "read" if read_only else "write" if hints.get("openWorldHint") is False else "external"
    )
    effect: Effect = pinned or (declared if trusted else "external")
    return effect, trusted and not read_only and hints.get("idempotentHint") is True


# --- SEP-2243: the `x-mcp-header` declarations of a tool's input schema ---

_TOKEN = re.compile(r"[!#$%&'*+\-.^_`|~0-9A-Za-z]+")
_HEADER_TYPES = ("string", "integer", "boolean")
_UNREACHABLE = (
    "items",
    "prefixItems",
    "contains",
    "additionalProperties",
    "unevaluatedProperties",
    "unevaluatedItems",
    "propertyNames",
    "patternProperties",
    "dependentSchemas",
    "oneOf",
    "anyOf",
    "allOf",
    "not",
    "if",
    "then",
    "else",
    "$defs",
    "definitions",
)
_BY_NAME = ("patternProperties", "dependentSchemas", "$defs", "definitions")

Declaration = tuple[tuple[str, ...], str]
"""Where an argument mirrored into a header sits in the arguments, and the header's name."""


def header_declarations(schema: JsonSchema) -> list[Declaration] | None:
    """Return the `x-mcp-header` declarations of an input schema, or None when one is invalid.

    A declaration sits on a property reached through `properties` keys only, names a non-empty
    RFC 9110 token unique without case, on a `string`, `integer` or `boolean` property. MCP says a
    client must exclude a tool whose declarations break a rule, as the official SDK does.
    """
    found: list[Declaration] = []
    seen: set[str] = set()

    def valid(node: JsonValue, path: tuple[str, ...], reachable: bool) -> bool:
        if not isinstance(node, dict):
            return True
        if "x-mcp-header" in node:
            raw = node["x-mcp-header"]
            if not reachable or not path or not isinstance(raw, str):
                return False
            if _TOKEN.fullmatch(raw) is None or node.get("type") not in _HEADER_TYPES:
                return False
            if raw.lower() in seen:
                return False
            seen.add(raw.lower())
            found.append((path, raw))
        properties = node.get("properties")
        if isinstance(properties, dict):
            for key, child in properties.items():
                if not valid(child, (*path, key), reachable):
                    return False
        for keyword in _UNREACHABLE:
            sub = node.get(keyword)
            branches = (
                sub
                if isinstance(sub, list)
                else list(sub.values())
                if isinstance(sub, dict) and keyword in _BY_NAME
                else [sub]
            )
            if not all(valid(branch, (*path, keyword), False) for branch in branches):
                return False
        return True

    return found if valid(schema, (), True) else None


# --- What a tool call's result gives the model ---


def failed(message: str) -> ToolError:
    """Return a failed tool call, as a value for the model (ADR 0010, section 2)."""
    return ToolError(code="tool_failed", message=message)


def output_of(result: Mapping[str, JsonValue]) -> JsonValue | ToolError:
    """Return the structured content, else the content array; an error carries the server's text."""
    content = result.get("content")
    blocks = content if isinstance(content, list) else []
    if result.get("isError") is not True:
        structured = result.get("structuredContent")
        return blocks if structured is None else structured
    texts = [b["text"] for b in blocks if isinstance(b, dict) and isinstance(b.get("text"), str)]
    return failed("\n".join(map(str, texts)) or "the MCP tool reported an error")
