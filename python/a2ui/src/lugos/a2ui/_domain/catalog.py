# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""read_catalog (ADR 0006, section 6): the application's closed catalogue, read once, never fetched.

Anything outside the M3 scope is a configuration error that names its place.
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import NoReturn

from lugos.core import JsonSchema, JsonValue, LugosConfigError

from .common_types import COMMON_REF, COMMON_TYPES, IMPLICIT_PROPERTIES, LOCAL_REF, ref_name
from .json import is_json_object, is_list, is_record, js_string, not_json_at, pointer


@dataclass(frozen=True, slots=True, kw_only=True)
class CatalogComponent:
    """One component: its closed schema, implicit properties included, and its nesting rules.

    `allowed_parents` and `allowed_children` are empty when the catalogue sets no rule, as in A2UI.
    """

    schema: JsonSchema
    allowed_parents: tuple[str, ...]
    allowed_children: tuple[str, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class Catalog:
    """A closed catalogue, as `read_catalog` returns it."""

    catalog_id: str
    components: Mapping[str, CatalogComponent]
    defs: Mapping[str, JsonSchema]


_TYPES = {"object", "array", "string", "number", "integer", "boolean", "null"}


def _fail(place: str, problem: str) -> NoReturn:
    raise LugosConfigError(f"A2UI catalogue, at `{place}`: {problem}")


def _is_name_list(value: object) -> bool:
    return is_list(value) and all(isinstance(item, str) for item in value)


_VALUES: dict[str, Callable[[JsonValue], bool]] = {
    "type": lambda value: js_string(value) in _TYPES,
    "enum": is_list,
    "required": _is_name_list,
    "oneOf": is_list,
    "properties": is_record,
    "description": lambda value: isinstance(value, str),
    "title": lambda value: isinstance(value, str),
    "$ref": lambda value: isinstance(value, str),
}
"""What each keyword's value must be."""
_KEYWORDS = {*_VALUES, "const", "additionalProperties", "items"}


def _check_ref(ref: str, place: str, defs: Mapping[str, JsonValue]) -> None:
    common = ref_name(COMMON_REF, ref)
    known = ref_name(LOCAL_REF, ref) in defs if common is None else common in COMMON_TYPES
    if not known:
        _fail(place, f"{ref} is neither a supported common type nor in this document's $defs")


def _check_schema(schema: JsonValue, place: str, defs: Mapping[str, JsonValue]) -> JsonSchema:
    """Check a schema against the supported subset of keywords, and return it."""
    if not isinstance(schema, dict):
        _fail(place, "a schema must be an object")
    for keyword, value in schema.items():
        at = pointer(place, keyword)
        if keyword not in _KEYWORDS:
            _fail(at, f"the keyword {keyword} is not supported")
        if keyword in _VALUES and not _VALUES[keyword](value):
            _fail(at, f"{keyword} has an invalid value")
        if isinstance(value, str) and keyword == "$ref":
            _check_ref(value, at, defs)
        if keyword == "items" or (
            keyword == "additionalProperties" and not isinstance(value, bool)
        ):
            _check_schema(value, at, defs)
        if isinstance(value, dict) and keyword == "properties":
            for key, item in value.items():
                _check_schema(item, pointer(at, key), defs)
        if isinstance(value, list) and keyword == "oneOf":
            for index, item in enumerate(value):
                _check_schema(item, pointer(at, index), defs)
    return schema


def _read_names(value: JsonValue, place: str, known: Callable[[str], bool]) -> tuple[str, ...]:
    names = [item for item in value if isinstance(item, str)] if isinstance(value, list) else []
    if not isinstance(value, list) or len(names) != len(value):
        _fail(place, "expected a list of component names")
    for index, name in enumerate(names):
        if not known(name):
            _fail(pointer(place, index), f"{name} is not a component of the catalogue")
    return tuple(names)


def _read_component(
    name: str, value: JsonValue, every: Mapping[str, JsonValue], defs: Mapping[str, JsonValue]
) -> CatalogComponent:
    place = pointer("/components", name)
    if name == "Surface":
        _fail(place, "the name Surface is reserved")
    if not isinstance(value, dict):
        _fail(place, "a component must be a schema object")
    nesting = ("allowedParents", "allowedChildren")
    schema = _check_schema({k: v for k, v in value.items() if k not in nesting}, place, defs)
    properties = schema.get("properties", {})
    required = schema.get("required", [])
    constant = properties.get("component") if isinstance(properties, dict) else None
    if (
        not isinstance(properties, dict)
        or not isinstance(constant, dict)
        or constant.get("const") != name
    ):
        _fail(place, f'the component has no `component` constant "{name}"')
    return CatalogComponent(
        schema={
            **schema,
            "properties": {**properties, **IMPLICIT_PROPERTIES},
            "required": [*(required if isinstance(required, list) else []), "id"],
            "additionalProperties": False,
        },
        allowed_parents=_read_names(
            value.get("allowedParents", []),
            pointer(place, "allowedParents"),
            lambda other: other == "Surface" or other in every,
        ),
        allowed_children=_read_names(
            value.get("allowedChildren", []), pointer(place, "allowedChildren"), every.__contains__
        ),
    )


def read_catalog(*, document: object) -> Catalog:
    """Read the application's closed catalogue, a JSON value it imports.

    Raises `LugosConfigError`, naming the place, for a catalogue outside the M3 scope: no string
    `catalogId`, a component without its `component` constant or named `Surface`, a `$ref` outside
    the document other than to a supported common type, a keyword outside the supported subset, a
    non-empty `functions`, or `allowedParents` or `allowedChildren` naming an unknown component.
    """
    if not is_json_object(document):
        _fail(not_json_at(document) or "", "a catalogue is a JSON object nested at most 64 deep")
    catalog_id, components = document.get("catalogId"), document.get("components")
    functions, defs = document.get("functions", {}), document.get("$defs", {})
    if not isinstance(catalog_id, str):
        _fail("/catalogId", "catalogId is missing or not a string")
    if not isinstance(functions, (dict, list)):
        _fail("/functions", "not a list or map")
    if len(functions) > 0:
        _fail("/functions", "the catalogue declares a function")
    if not isinstance(defs, dict):
        _fail("/$defs", "$defs must be an object")
    if not isinstance(components, dict):
        _fail("/components", "components must be an object")
    read_defs = {
        name: _check_schema(schema, pointer("/$defs", name), defs) for name, schema in defs.items()
    }
    return Catalog(
        catalog_id=catalog_id,
        components={
            name: _read_component(name, schema, components, defs)
            for name, schema in components.items()
        },
        defs=read_defs,
    )
