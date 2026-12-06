# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""JSON text as the reference writes it, and the check that a value is JSON data."""

import json
import math
import re
from decimal import Decimal
from typing import TypeGuard

from lugos.core import JsonValue


def _number(value: float) -> str:
    """Write a double as ECMAScript's Number::toString does (ECMA-262, section 6.1.6.1.20)."""
    if not math.isfinite(value):
        return "null"
    if value == 0:
        return "0"
    _, digit_tuple, exponent = Decimal(repr(abs(value))).normalize().as_tuple()
    digits = "".join(map(str, digit_tuple))
    assert isinstance(exponent, int)
    k, n = len(digits), len(digits) + exponent
    if k <= n <= 21:
        text = digits + "0" * (n - k)
    elif 0 < n <= 21:
        text = f"{digits[:n]}.{digits[n:]}"
    elif -6 < n <= 0:
        text = "0." + "0" * -n + digits
    else:
        mantissa = digits[0] + ("." + digits[1:] if k > 1 else "")
        text = f"{mantissa}e{'+' if n > 0 else '-'}{abs(n - 1)}"
    return ("-" if value < 0 else "") + text


def _double(value: int) -> float:
    """Return the double an ECMAScript number holds for an integer: rounded, or infinite."""
    try:
        return float(value)
    except OverflowError:
        return math.inf if value > 0 else -math.inf


def _is_index(key: str) -> bool:
    """Whether `key` is an array index, which an ECMAScript object orders first."""
    return key.isdigit() and key.isascii() and str(int(key)) == key and int(key) < 2**32 - 1


def json_text(value: JsonValue) -> str:
    """Return the text of `JSON.stringify(value)`.

    It is compact, writes numbers as ECMAScript does (`1`, not `1.0`; `1e-7`; a large integer
    rounded to a double), keeps non-ASCII characters as they are, escapes lone surrogates and
    puts the keys that are array indexes first, in ascending order, as an ECMAScript object does.
    """
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    if isinstance(value, (int, float)):
        return _number(value if isinstance(value, float) else _double(value))
    if isinstance(value, str):
        text = json.dumps(value, ensure_ascii=False)
        return re.sub("[\ud800-\udfff]", lambda found: f"\\u{ord(found[0]):04x}", text)
    if isinstance(value, list):
        return "[" + ",".join(json_text(item) for item in value) + "]"
    keys = sorted((key for key in value if _is_index(key)), key=int)
    keys += [key for key in value if not _is_index(key)]
    return "{" + ",".join(f"{json_text(key)}:{json_text(value[key])}" for key in keys) + "}"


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
