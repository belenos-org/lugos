# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""JSON text as the reference's `JSON.stringify` writes it.

Numbers are written as ECMAScript writes them (`1`, not `1.0`; `1e-7`; an integer as the double it
rounds to; a non-finite number `null`), a lone surrogate is escaped, and an object puts the keys
that are array indexes first, in ascending order, as every ECMAScript object does. The same
algorithm as `lugos.evals` and `lugos.rag`, each package keeping its own copy.
"""

import json
import math
from decimal import Decimal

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


def _string(text: str) -> str:
    """Write a string as `JSON.stringify` does; a lone surrogate is escaped."""
    written = json.dumps(text, ensure_ascii=False)
    return "".join(f"\\u{ord(c):04x}" if 0xD800 <= ord(c) <= 0xDFFF else c for c in written)


def _is_index(key: str) -> bool:
    """Whether `key` is an array index, which an ECMAScript object orders first."""
    return key.isdigit() and key.isascii() and str(int(key)) == key and int(key) < 2**32 - 1


def json_text(value: JsonValue) -> str:
    """Return the text of `JSON.stringify(value)`."""
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    if isinstance(value, int):
        try:
            return _number(float(value))
        except OverflowError:
            return "null"
    if isinstance(value, float):
        return _number(value)
    if isinstance(value, str):
        return _string(value)
    if isinstance(value, list):
        return "[" + ",".join(json_text(item) for item in value) + "]"
    keys = sorted((key for key in value if _is_index(key)), key=int)
    keys += [key for key in value if not _is_index(key)]
    return "{" + ",".join(f"{_string(key)}:{json_text(value[key])}" for key in keys) + "}"
