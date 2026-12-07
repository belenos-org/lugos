# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""JSON text as the reference's `JSON.parse` reads it; `lugos.core.json_text` writes it."""

import json

from lugos.core import JsonValue, LugosError

WHITESPACE = (
    "\t\n\v\f\r \u00a0\u1680"
    + "".join(map(chr, range(0x2000, 0x200B)))
    + ("\u2028\u2029\u202f\u205f\u3000\ufeff")
)
"""ECMAScript's white space and line terminators: what `\\s` matches and `trim` removes."""


def _refuse(constant: str) -> JsonValue:
    raise ValueError(f"{constant} is not JSON")


def parse(text: str) -> JsonValue:
    """Parse JSON text as `JSON.parse` does; raise `ValueError` on anything else."""
    value: JsonValue = json.loads(text, parse_constant=_refuse)
    return value


def invalid(where: str, expected: str) -> LugosError:
    """Return the error of a value that is not one of the reference's forms (divergence D-2)."""
    return LugosError("wire_invalid", f"{where} must be {expected}")
