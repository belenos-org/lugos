# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""JSON values, the absent marker, and the generic converter driven by the dataclass fields.

A frozen dataclass is written as a JSON object whose keys are its field names in camelCase. A
field is left out when it holds `UNSET`, or holds `None` or `False` when that is its default; a
field whose metadata names a `wrap` key is written inside an object under that key. A value whose
declared type is a union carries its class's tag (`@tag`), and so does each value of a field
whose metadata is `TAGGED`. Reading checks every field against its declared
type: any other form raises `LugosError` `wire_invalid` (divergence D-2).
"""

import dataclasses
import math
import types
from collections.abc import Callable, Mapping
from enum import Enum
from typing import Final, ForwardRef, Literal, TypeAlias, TypeGuard, TypeVar, Union, get_args
from typing import get_origin as origin

from .errors import LugosError

JsonValue: TypeAlias = dict[str, "JsonValue"] | list["JsonValue"] | str | int | float | bool | None
"""A value that `json.loads` returns and `json.dumps` writes back."""

_JSON = set(get_args(JsonValue))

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

_C = TypeVar("_C", bound=type)
_T = TypeVar("_T")

_TAGS: dict[type, tuple[str, str]] = {}
_ONE_OF: dict[type, tuple[str, ...]] = {}

TAGGED: Final[Mapping[str, object]] = {"tagged": True}
"""Field metadata: each value of the field carries its class's tag."""


def tag(key: str, name: str) -> Callable[[_C], _C]:
    """Register the tag a class carries: its key (`type`, `kind`, `role`, `answer`) holds `name`."""

    def register(cls: _C) -> _C:
        _TAGS[cls] = (key, name)
        return cls

    return register


def exactly_one(*keys: str) -> Callable[[_C], _C]:
    """Register the keys of which a class's JSON form holds exactly one: reading checks it."""

    def register(cls: _C) -> _C:
        _ONE_OF[cls] = keys
        return cls

    return register


def invalid(where: str, expected: str) -> LugosError:
    """Return the error of a value that is not one of the reference's forms (divergence D-2)."""
    return LugosError("wire_invalid", f"{where} must be {expected}")


def _is_list(value: object) -> TypeGuard[list[object]]:
    return isinstance(value, list)


def _is_tuple(value: object) -> TypeGuard[tuple[object, ...]]:
    return isinstance(value, tuple)


def _is_dict(value: object) -> TypeGuard[dict[object, object]]:
    return isinstance(value, dict)


def is_json_value(value: object) -> TypeGuard[JsonValue]:
    """Whether `value` is JSON data: anything `json.loads` returns, with finite numbers."""
    if value is None or isinstance(value, (bool, int, str)):
        return True
    if isinstance(value, float):
        return math.isfinite(value)
    if _is_dict(value):
        return all(isinstance(key, str) and is_json_value(item) for key, item in value.items())
    return _is_list(value) and all(map(is_json_value, value))


def read_object(value: JsonValue, where: str) -> Mapping[str, JsonValue]:
    """Return `value` as a JSON object."""
    if not isinstance(value, dict):
        raise invalid(where, "an object")
    return value


def _camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(word.capitalize() for word in rest)


def _members(kind: object) -> list[object]:
    """Return the members of a union, without `None` and `UNSET`; any other type alone."""
    if origin(kind) not in (Union, types.UnionType):
        return [kind]
    return [each for each in get_args(kind) if each is not type(None) and each != Absent]


def _optional(field: dataclasses.Field[object]) -> bool:
    return any(field.default is each for each in (UNSET, None, False))


def write(kind: object, value: object, tagged: bool = False) -> JsonObject:
    """Return the JSON object of the dataclass `value`, whose declared type is `kind`."""
    if not dataclasses.is_dataclass(value) or isinstance(value, type):
        raise invalid(type(value).__name__, "a dataclass")
    out: JsonObject = {}
    found = _TAGS.get(type(value))
    if found is not None and (tagged or len(_members(kind)) > 1):
        out[found[0]] = found[1]
    for field in dataclasses.fields(value):
        item: object = getattr(value, field.name)
        if item is UNSET or (item is field.default and _optional(field)):
            continue
        written = _write(field.type, item, field.metadata.get("tagged") is True)
        wrap = field.metadata.get("wrap")
        out[_camel(field.name)] = {wrap: written} if isinstance(wrap, str) else written
    return out


def _write(kind: object, value: object, tagged: bool) -> JsonValue:
    if _is_tuple(value):
        # The declared type may be a union holding the tuple, such as `str | tuple[Part, ...]`.
        item = next(get_args(each)[0] for each in _members(kind) if origin(each) is tuple)
        return [_write(item, each, tagged) for each in value]
    if is_json_value(value):
        return value
    return write(kind, value, tagged)


def read(kind: type[_T], value: JsonValue, where: str) -> _T:
    """Read the dataclass `kind` from its JSON object."""
    found = read_as(kind, value, where)
    assert isinstance(found, kind)
    return found


def read_as(kind: object, value: JsonValue, where: str, tagged: bool = False) -> object:
    """Read a value of the declared type `kind`: a dataclass, a union, a tuple or a literal."""
    if kind is str or kind is bool:
        if type(value) is not kind:
            raise invalid(where, "a string" if kind is str else "a boolean")
        return value
    if kind is int:
        if isinstance(value, float) and value.is_integer():
            return int(value)
        if isinstance(value, bool) or not isinstance(value, int):
            raise invalid(where, "an integer")
        return value
    if isinstance(kind, (str, ForwardRef)) or kind is object or _JSON <= set(get_args(kind)):
        return value
    if origin(kind) is Literal:
        choices = get_args(kind)
        if any(value == choice and type(value) is type(choice) for choice in choices):
            return value
        raise invalid(where, f"one of {', '.join(map(str, choices))}")
    if origin(kind) is dict:
        return dict(read_object(value, where))
    if origin(kind) is tuple:
        if not isinstance(value, list):
            raise invalid(where, "an array")
        item = get_args(kind)[0]
        return tuple(read_as(item, each, f"{where}[{at}]", tagged) for at, each in enumerate(value))
    members = _members(kind)
    if len(members) > 1:
        return _read_union(members, value, where)
    if members[0] is not kind:
        return read_as(members[0], value, where, tagged)
    if not isinstance(kind, type) or not dataclasses.is_dataclass(kind):
        raise invalid(where, f"a {kind}")
    return _read_class(kind, value, where, tagged)


def _read_union(members: list[object], value: JsonValue, where: str) -> object:
    """Read the member whose tag the value holds, else the first untagged member that reads it."""
    tags = {each: _TAGS[each] for each in members if isinstance(each, type) and each in _TAGS}
    for each, (key, name) in tags.items():
        if isinstance(value, dict) and value.get(key) == name:
            return _read_class(each, value, where, tagged=False)
    for each in members:
        if not (isinstance(each, type) and each in tags):
            try:
                return read_as(each, value, where)
            except LugosError:
                continue
    keys = {key for key, _ in tags.values()}
    if isinstance(value, dict) and len(keys) == 1:
        where = f"{where}.{keys.pop()}"
    raise invalid(where, "one of " + ", ".join(name for _, name in tags.values()))


def _read_class(cls: type, value: JsonValue, where: str, tagged: bool) -> object:
    item = read_object(value, where)
    if tagged and item.get(_TAGS[cls][0]) != _TAGS[cls][1]:
        raise invalid(f"{where}.{_TAGS[cls][0]}", _TAGS[cls][1])
    values: dict[str, object] = {}
    for field in dataclasses.fields(cls):
        key = _camel(field.name)
        if key not in item:
            if _optional(field):
                continue
            raise invalid(f"{where}.{key}", "present")
        raw, wrap = item[key], field.metadata.get("wrap")
        if isinstance(wrap, str):
            wrapper = read_object(raw, f"{where}.{key}")
            if wrap not in wrapper:
                raise invalid(f"{where}.{key}.{wrap}", "present")
            raw = wrapper[wrap]
        flag = field.metadata.get("tagged") is True
        values[field.name] = read_as(field.type, raw, f"{where}.{key}", flag)
    keys = _ONE_OF.get(cls, ())
    if keys and sum(key in item for key in keys) != 1:
        raise invalid(where, f"an object holding exactly one of {' and '.join(keys)}")
    return cls(**values)
