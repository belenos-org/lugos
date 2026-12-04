# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""JSON values, the absent marker, and the readers and writers the converters share."""

from collections.abc import Callable, Mapping
from enum import Enum
from typing import Final, Literal, TypeAlias, TypeVar

from .errors import LugosError

JsonValue: TypeAlias = "dict[str, JsonValue] | list[JsonValue] | str | int | float | bool | None"
"""A value that `json.loads` returns and `json.dumps` writes back."""

JsonObject: TypeAlias = dict[str, JsonValue]
"""A JSON object, as a converter writes it."""

JsonSchema: TypeAlias = dict[str, JsonValue]
"""A JSON Schema document, kept as plain data."""


class Unset(Enum):
    """The type of `UNSET`."""

    UNSET = "UNSET"

    def __repr__(self) -> str:
        """Write the marker as its name."""
        return "UNSET"


UNSET: Final = Unset.UNSET
"""Marks a field that is absent from the JSON form, where the reference tells absent from `null`."""

Absent: TypeAlias = Literal[Unset.UNSET]

_T = TypeVar("_T", bound=str)
_V = TypeVar("_V")

Reader: TypeAlias = Mapping[str, JsonValue]


def invalid(where: str, expected: str) -> LugosError:
    """Return the error of a value that is not one of the reference's forms (divergence D-2)."""
    return LugosError("wire_invalid", f"{where} must be {expected}")


def read_object(value: JsonValue, where: str) -> Reader:
    """Return `value` as a JSON object."""
    if not isinstance(value, dict):
        raise invalid(where, "an object")
    return value


def read_list(value: Reader, key: str, where: str) -> list[JsonValue]:
    """Return the array at `key`."""
    item = value.get(key)
    if not isinstance(item, list):
        raise invalid(f"{where}.{key}", "an array")
    return item


def read_strings(value: Reader, key: str, where: str) -> tuple[str, ...]:
    """Return the array of strings at `key`."""
    items = read_list(value, key, where)
    if not all(isinstance(item, str) for item in items):
        raise invalid(f"{where}.{key}", "an array of strings")
    return tuple(str(item) for item in items)


def read_str(value: Reader, key: str, where: str) -> str:
    """Return the string at `key`."""
    item = value.get(key)
    if not isinstance(item, str):
        raise invalid(f"{where}.{key}", "a string")
    return item


def read_bool(value: Reader, key: str, where: str) -> bool:
    """Return the boolean at `key`."""
    item = value.get(key)
    if not isinstance(item, bool):
        raise invalid(f"{where}.{key}", "a boolean")
    return item


def read_int(value: Reader, key: str, where: str) -> int:
    """Return the integer at `key`; an integral float counts, as JSON does not tell them apart."""
    item = value.get(key)
    if isinstance(item, float) and item.is_integer():
        return int(item)
    if isinstance(item, bool) or not isinstance(item, int):
        raise invalid(f"{where}.{key}", "an integer")
    return item


def read_choice(value: JsonValue, choices: tuple[_T, ...], where: str) -> _T:
    """Return `value` if it is one of `choices`, the words of a closed set."""
    for choice in choices:
        if value == choice:
            return choice
    raise invalid(where, f"one of {', '.join(choices)}")


def optional(
    value: Reader, key: str, where: str, read: Callable[[Reader, str, str], _V]
) -> _V | None:
    """Return `read(value, key, where)`, or None when the key is absent."""
    return read(value, key, where) if key in value else None


def read_optional_int(value: Reader, key: str, where: str) -> int | None:
    """Return the integer at `key`, or None when the key is absent."""
    return optional(value, key, where, read_int)


def read_optional_str(value: Reader, key: str, where: str) -> str | None:
    """Return the string at `key`, or None when the key is absent."""
    return optional(value, key, where, read_str)


def read_value(value: Reader, key: str, where: str) -> JsonValue:
    """Return the JSON value at `key`, which must be present (`null` counts)."""
    if key not in value:
        raise invalid(f"{where}.{key}", "present")
    return value[key]


def read_json(value: Reader, key: str) -> JsonValue | Absent:
    """Return the JSON value at `key`, `None` for `null`, or `UNSET` when the key is absent."""
    return value[key] if key in value else UNSET


def put(target: JsonObject, key: str, value: JsonValue | Absent) -> None:
    """Write `value` at `key` unless it is `UNSET` (an absent field; `None` is JSON `null`)."""
    if value is not UNSET:
        target[key] = value


def put_some(target: JsonObject, key: str, value: JsonValue) -> None:
    """Write `value` at `key` unless it is None (an optional field that cannot be `null`)."""
    if value is not None:
        target[key] = value
