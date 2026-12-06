# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""JSON text as the reference's `JSON.stringify` and `JSON.parse` write and read it.

The reference's text is the contract: numbers are written as ECMAScript writes them (`1`, not
`1.0`; `1e+21`), object keys keep their order, except that keys which are array indexes come
first, in ascending order, as in every ECMAScript object.
"""

import json
import math
from collections.abc import Mapping
from decimal import Decimal

from lugos.core import JsonValue, LugosError

WHITESPACE = (
    "\t\n\v\f\r \u00a0\u1680"
    + "".join(map(chr, range(0x2000, 0x200B)))
    + ("\u2028\u2029\u202f\u205f\u3000\ufeff")
)
"""ECMAScript's white space and line terminators: what `\\s` matches and `trim` removes."""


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


def _string(text: str) -> str:
    """Write a string as `JSON.stringify` does; a lone surrogate is escaped."""
    written = json.dumps(text, ensure_ascii=False)
    return "".join(f"\\u{ord(c):04x}" if 0xD800 <= ord(c) <= 0xDFFF else c for c in written)


def _is_index(key: str) -> bool:
    """Whether `key` is an array index, which an ECMAScript object orders first."""
    return key.isdigit() and key.isascii() and str(int(key)) == key and int(key) < 2**32 - 1


def ordered(value: Mapping[str, JsonValue]) -> list[tuple[str, JsonValue]]:
    """Return the members of an object in the order of an ECMAScript object's own keys."""
    indexes = sorted((key for key in value if _is_index(key)), key=int)
    return [(key, value[key]) for key in indexes] + [
        (key, item) for key, item in value.items() if not _is_index(key)
    ]


def json_text(value: JsonValue) -> str:
    """Return the text of `JSON.stringify(value)`."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return _number(_double(value))
    if isinstance(value, float):
        return _number(value)
    if isinstance(value, str):
        return _string(value)
    if isinstance(value, list):
        return "[" + ",".join(json_text(item) for item in value) + "]"
    return "{" + ",".join(f"{_string(k)}:{json_text(v)}" for k, v in ordered(value)) + "}"


def _refuse(constant: str) -> JsonValue:
    raise ValueError(f"{constant} is not JSON")


def parse(text: str) -> JsonValue:
    """Parse JSON text as `JSON.parse` does; raise `ValueError` on anything else."""
    value: JsonValue = json.loads(text, parse_constant=_refuse)
    return value


def invalid(where: str, expected: str) -> LugosError:
    """Return the error of a value that is not one of the reference's forms (divergence D-2)."""
    return LugosError("wire_invalid", f"{where} must be {expected}")
