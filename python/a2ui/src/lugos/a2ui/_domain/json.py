# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""JSON data as A2UI sees it: bounded nesting, JSON Pointer places and UAX #31 identifiers."""

import math
from collections.abc import Mapping
from typing import TypeGuard

from lugos.core import JsonValue, json_text

MAX_DEPTH = 64
"""The deepest nesting a payload or a catalogue may have; it also bounds self-references."""


def is_identifier(text: str) -> bool:
    r"""Whether `text` is an A2UI id or extension key: a UAX #31 identifier (ADR 0006, section 6).

    `str.isidentifier` applies `^[\p{XID_Start}_][\p{XID_Continue}]*$` with the running Python's
    Unicode tables, so a code point assigned after them is refused (divergence D-48).
    """
    return text.isidentifier()


def is_record(value: object) -> TypeGuard[Mapping[object, object]]:
    """Whether `value` is a JSON object."""
    return isinstance(value, dict)


def is_list(value: object) -> TypeGuard[list[object]]:
    """Whether `value` is a JSON array."""
    return isinstance(value, list)


def pointer(path: str, key: object) -> str:
    """Return the JSON Pointer of `key` under `path`, escaped as RFC 6901 requires."""
    return f"{path}/{str(key).replace('~', '~0').replace('/', '~1')}"


def not_json_at(value: object, path: str = "", depth: int = 0) -> str | None:
    """Return the place of the first value that is not JSON data nested at most 64 deep, or None.

    A self-referencing value fails at the depth limit.
    """
    if value is None or isinstance(value, (str, bool, int)):
        return None
    if isinstance(value, float):
        return None if math.isfinite(value) else path
    if not (is_record(value) or is_list(value)) or depth >= MAX_DEPTH:
        return path
    entries = value.items() if is_record(value) else enumerate(value)
    for key, item in entries:
        if is_record(value) and not isinstance(key, str):
            return path
        place = not_json_at(item, pointer(path, key), depth + 1)
        if place is not None:
            return place
    return None


def is_json(value: object) -> TypeGuard[JsonValue]:
    """Whether `value` is JSON data nested at most `MAX_DEPTH` deep."""
    return not_json_at(value) is None


def is_json_object(value: object) -> TypeGuard[dict[str, JsonValue]]:
    """Whether `value` is a JSON object of JSON data nested at most `MAX_DEPTH` deep."""
    return is_record(value) and is_json(value)


def js_string(value: object) -> str:
    """Return `String(value)` as the reference writes it in a message."""
    if is_list(value):
        return ",".join("" if item is None else js_string(item) for item in value)
    if is_record(value):
        return "[object Object]"
    return json_text(value) if is_json(value) and not isinstance(value, str) else str(value)


def same(a: object, b: object) -> bool:
    """Equality of JSON values, ignoring key order: `1` and `1.0` are equal, `True` and `1` not."""
    return is_json(a) and is_json(b) and json_text(_sorted(a)) == json_text(_sorted(b))


def _sorted(value: JsonValue) -> JsonValue:
    if isinstance(value, dict):
        return {key: _sorted(value[key]) for key in sorted(value)}
    if isinstance(value, list):
        return [_sorted(item) for item in value]
    return value
