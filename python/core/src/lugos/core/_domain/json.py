# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""JSON values, the absent marker, and the readers the converters share."""

from collections.abc import Mapping
from enum import Enum
from typing import Final, Literal, TypeAlias

from .errors import LugosError

JsonValue: TypeAlias = "dict[str, JsonValue] | list[JsonValue] | str | int | float | bool | None"
"""A value that `json.loads` returns and `json.dumps` writes back."""


class Unset(Enum):
    """The type of `UNSET`."""

    UNSET = "UNSET"

    def __repr__(self) -> str:
        """Write the marker as its name."""
        return "UNSET"


UNSET: Final = Unset.UNSET
"""Marks a field that is absent from the JSON form, where the reference tells absent from `null`."""

Absent: TypeAlias = Literal[Unset.UNSET]


def invalid(where: str, expected: str) -> LugosError:
    """Return the error of a value that is not one of the reference's forms (divergence D-2)."""
    return LugosError("wire_invalid", f"{where} must be {expected}")


def read_object(value: JsonValue, where: str) -> Mapping[str, JsonValue]:
    """Return `value` as a JSON object."""
    if not isinstance(value, dict):
        raise invalid(where, "an object")
    return value


def read_str(value: Mapping[str, JsonValue], key: str, where: str) -> str:
    """Return the string at `key`."""
    item = value.get(key)
    if not isinstance(item, str):
        raise invalid(f"{where}.{key}", "a string")
    return item


def read_int(value: Mapping[str, JsonValue], key: str, where: str) -> int:
    """Return the integer at `key`; an integral float counts, as JSON does not tell them apart."""
    item = value.get(key)
    if isinstance(item, float) and item.is_integer():
        return int(item)
    if isinstance(item, bool) or not isinstance(item, int):
        raise invalid(f"{where}.{key}", "an integer")
    return item


def read_optional_int(value: Mapping[str, JsonValue], key: str, where: str) -> int | None:
    """Return the integer at `key`, or None when the key is absent."""
    return read_int(value, key, where) if key in value else None
