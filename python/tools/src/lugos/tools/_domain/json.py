# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""JSON text as the reference writes it, and the check that a value is JSON data."""

import json
import re
from typing import TypeGuard

from lugos.core import JsonValue


def json_text(value: JsonValue) -> str:
    """Return the text of `JSON.stringify(value)`.

    It is compact, keeps non-ASCII characters as they are and escapes lone surrogates.
    """
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return re.sub("[\ud800-\udfff]", lambda found: f"\\u{ord(found[0]):04x}", text)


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
