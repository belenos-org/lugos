# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Canonical JSON (RFC 8785), as `scripts/conformance/canonical.ts` writes it.

Object keys are sorted by UTF-16 code units, there is no whitespace, and strings and numbers are
written as ECMAScript's `JSON.stringify` writes them (`lugos.core.json_text`), so the text is the
same in every language.
"""

from lugos.core import JsonValue, json_text


def _utf16(key: str) -> bytes:
    """Return the sort key of an object key: its UTF-16 code units."""
    return key.encode("utf-16-be", "surrogatepass")


def canonical(value: JsonValue) -> str:
    """Return the RFC 8785 text of a JSON value.

    An integer is written as the double JavaScript would hold, so `10**21` is `1e+21`; a
    non-finite number raises `ValueError`, as it has no JSON text.
    """
    if isinstance(value, dict):
        members = sorted(value.items(), key=lambda member: _utf16(member[0]))
        return "{" + ",".join(f"{json_text(key)}:{canonical(item)}" for key, item in members) + "}"
    if isinstance(value, list):
        return "[" + ",".join(canonical(item) for item in value) + "]"
    text = json_text(value)
    if text == "null" and value is not None:
        raise ValueError("canonical JSON: a non-finite number, or an integer past the doubles")
    return text
