# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Canonical JSON (RFC 8785), as `scripts/conformance/canonical.ts` writes it.

Object keys are sorted by UTF-16 code units, there is no whitespace, and strings and numbers are
written as ECMAScript's `JSON.stringify` writes them, so the text is the same in every language.
"""

import math
from decimal import Decimal

from lugos.core import JsonValue

_ESCAPES = {
    '"': '\\"',
    "\\": "\\\\",
    "\b": "\\b",
    "\t": "\\t",
    "\n": "\\n",
    "\f": "\\f",
    "\r": "\\r",
}


def _string(text: str) -> str:
    """Write a string as `JSON.stringify` does: short escapes, then hexadecimal escapes."""
    out: list[str] = []
    for char in text:
        code = ord(char)
        if char in _ESCAPES:
            out.append(_ESCAPES[char])
        elif code < 0x20 or 0xD800 <= code <= 0xDFFF:
            out.append(f"\\u{code:04x}")
        else:
            out.append(char)
    return '"' + "".join(out) + '"'


def _number(value: float) -> str:
    """Write a double as ECMAScript's Number::toString does (ECMA-262, section 6.1.6.1.20)."""
    if not math.isfinite(value):
        raise ValueError(f"canonical JSON: {value} is not a finite number")
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    # repr gives the shortest digits that round-trip, as ECMAScript requires.
    _, digit_tuple, exponent = Decimal(repr(abs(value))).normalize().as_tuple()
    digits = "".join(map(str, digit_tuple))
    if not isinstance(exponent, int):
        raise ValueError(f"canonical JSON: {value} is not a finite number")
    k = len(digits)
    n = k + exponent
    if k <= n <= 21:
        text = digits + "0" * (n - k)
    elif 0 < n <= 21:
        text = f"{digits[:n]}.{digits[n:]}"
    elif -6 < n <= 0:
        text = "0." + "0" * -n + digits
    else:
        mantissa = digits[0] + ("." + digits[1:] if k > 1 else "")
        text = f"{mantissa}e{'+' if n - 1 >= 0 else '-'}{abs(n - 1)}"
    return sign + text


def _utf16(key: str) -> bytes:
    """Return the sort key of an object key: its UTF-16 code units."""
    return key.encode("utf-16-be", "surrogatepass")


def canonical(value: JsonValue) -> str:
    """Return the RFC 8785 text of a JSON value.

    An integer is written as the double JavaScript would hold, so `10**21` is `1e+21`; a
    non-finite number raises `ValueError`, as it has no JSON text.
    """
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        try:
            return _number(float(value))
        except OverflowError:
            raise ValueError("canonical JSON: an integer past the double range") from None
    if isinstance(value, float):
        return _number(value)
    if isinstance(value, str):
        return _string(value)
    if isinstance(value, list):
        return "[" + ",".join(canonical(item) for item in value) + "]"
    members = sorted(value.items(), key=lambda member: _utf16(member[0]))
    return "{" + ",".join(f"{_string(key)}:{canonical(item)}" for key, item in members) + "}"
