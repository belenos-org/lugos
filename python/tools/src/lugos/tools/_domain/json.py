# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The byte length of a JSON text, and the check that a value is JSON data."""

from typing import TypeGuard

from lugos.core import JsonValue


def utf8_length(text: str) -> int:
    """Return the UTF-8 byte length of a text."""
    return len(text.encode("utf-8"))


def is_json(value: object) -> TypeGuard[JsonValue]:
    """Whether `value` is JSON data: what `json.loads` returns."""
    if value is None or isinstance(value, (str, int, float)):
        return True
    if _is_list(value):
        return all(is_json(item) for item in value)
    if _is_dict(value):
        return all(isinstance(key, str) and is_json(item) for key, item in value.items())
    return False


def is_whole(value: object, least: int) -> bool:
    """Whether `value` is an integer, not a boolean, of at least `least`."""
    return isinstance(value, int) and not isinstance(value, bool) and value >= least


def _is_list(value: object) -> TypeGuard[list[object]]:
    return isinstance(value, list)


def _is_dict(value: object) -> TypeGuard[dict[object, object]]:
    return isinstance(value, dict)
