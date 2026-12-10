# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""check_messages (ADR 0006, section 6): one complete createSurface, checked against the catalogue.

Every problem is a value; nothing here raises, whatever the payload.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal, TypeAlias

from lugos.core import json_text

from .catalog import Catalog, CatalogComponent
from .common_types import COMMON_REF, COMMON_TYPES, LOCAL_REF, envelope, ref_name
from .json import is_identifier, is_json, is_list, is_record, js_string, not_json_at, pointer, same

A2uiErrorCode: TypeAlias = Literal["VALIDATION_FAILED", "UNALLOWED_PARENT", "UNALLOWED_CHILD"]
"""The A2UI error codes."""


@dataclass(frozen=True, slots=True, kw_only=True)
class A2uiError:
    """One problem of a payload; `path` is a JSON Pointer into the checked value."""

    code: A2uiErrorCode
    path: str
    message: str
    surface_id: str | None = None


_MAX_SCHEMA_DEPTH = 256
"""Bounds on the schema work of one check, so that no catalogue or payload can exhaust it."""
_MAX_STEPS = 1_000_000
_ABSENT = object()
_KINDS: dict[str, type[object]] = {
    "null": type(None),
    "array": list,
    "object": dict,
    "string": str,
    "boolean": bool,
}


@dataclass(frozen=True, slots=True)
class _Problem:
    path: str
    message: str


@dataclass(slots=True)
class _Node:
    id: str
    type: str
    path: str
    kids: list[tuple[str, str]]
    """The ids it references as children, each with the place of the reference."""


def _has_type(value: object, kind: object) -> bool:
    if kind == "integer":
        return isinstance(value, int | float) and not isinstance(value, bool) and value % 1 == 0
    if kind == "number":
        return isinstance(value, int | float) and not isinstance(value, bool)
    return isinstance(kind, str) and kind in _KINDS and isinstance(value, _KINDS[kind])


@dataclass(slots=True)
class _Checker:
    catalog: Catalog
    errors: list[A2uiError] = field(default_factory=lambda: list[A2uiError]())
    surface_id: str | None = None
    steps: int = _MAX_STEPS
    kids: list[tuple[str, str]] = field(default_factory=lambda: list[tuple[str, str]]())
    """The children the value being checked references, as `ComponentId`s."""

    def report(self, path: str, message: str, code: A2uiErrorCode = "VALIDATION_FAILED") -> None:
        self.errors.append(
            A2uiError(code=code, path=path, message=message, surface_id=self.surface_id)
        )

    def rules_of(self, kind: str) -> CatalogComponent | None:
        return self.catalog.components.get(kind)

    def resolve(self, ref: str) -> object:
        common = COMMON_TYPES.get(ref_name(COMMON_REF, ref) or "")
        return (
            common if common is not None else self.catalog.defs.get(ref_name(LOCAL_REF, ref) or "")
        )

    def one_of(
        self, forms: Sequence[object], value: object, path: str, depth: int
    ) -> list[_Problem]:
        """Check a `oneOf`: exactly one form must hold, and only its children count."""
        outer, matched = self.kids, list[list[tuple[str, str]]]()
        for form in forms:
            self.kids = []
            if not self.check(form, value, path, depth + 1):
                matched.append(self.kids)
        self.kids = [*outer, *(matched[0] if len(matched) == 1 else [])]
        if len(matched) == 1:
            return []
        call = ", and no function may be called" if is_record(value) and "@call" in value else ""
        return [_Problem(path, f"{len(matched)} of the allowed forms match, not 1{call}")]

    def check(self, schema: object, value: object, path: str, depth: int = 0) -> list[_Problem]:
        self.steps -= 1
        if self.steps < 0 or depth > _MAX_SCHEMA_DEPTH or not is_record(schema):
            return [_Problem(path, "cannot be checked")]
        ref = schema.get("$ref")
        if isinstance(ref, str):
            problems = self.check(self.resolve(ref), value, path, depth + 1)
            if problems:
                return problems
            if ref_name(COMMON_REF, ref) == "ComponentId" and isinstance(value, str):
                self.kids.append((value, path))
        kind = schema.get("type", _ABSENT)
        if kind is not _ABSENT and not _has_type(value, kind):
            return [_Problem(path, f"expected {js_string(kind)}")]
        constant = schema.get("const", _ABSENT)
        if constant is not _ABSENT and not same(value, constant):
            return [_Problem(path, f"expected {_text(constant)}")]
        allowed, forms, items = (
            schema.get("enum"),
            schema.get("oneOf"),
            schema.get("items", _ABSENT),
        )
        if is_list(allowed) and not any(same(value, item) for item in allowed):
            return [_Problem(path, f"expected one of {_text(allowed)}")]
        alternatives = self.one_of(forms, value, path, depth) if is_list(forms) else []
        if alternatives:
            return alternatives
        if is_list(value) and items is not _ABSENT:
            return [
                problem
                for index, item in enumerate(value)
                for problem in self.check(items, item, pointer(path, index), depth + 1)
            ]
        if not is_record(value):
            return []
        declared = schema.get("properties")
        properties: Mapping[object, object] = declared if is_record(declared) else {}
        problems: list[_Problem] = []
        for key, item in value.items():
            rule = properties.get(key, schema.get("additionalProperties"))
            if rule is False:
                problems.append(_Problem(pointer(path, key), f"unknown property {key}"))
            elif rule is not None and rule is not True:
                problems += self.check(rule, item, pointer(path, key))
        required = schema.get("required")
        for key in map(js_string, required if is_list(required) else []):
            if key not in value:
                problems.append(_Problem(pointer(path, key), f"{key} is missing"))
        return problems

    def component(self, item: object, path: str) -> _Node | None:
        """Check one component against its catalogue entry; return its node when it has an id."""
        self.kids = []
        if not is_record(item):
            self.report(path, "a component must be an object")
            return None
        kind = item.get("component", _ABSENT)
        rules = self.rules_of(kind) if isinstance(kind, str) else None
        if rules is None:
            self.report(f"{path}/component", f"unknown component {_string(kind)}")
        for problem in [] if rules is None else self.check(rules.schema, item, path):
            self.report(problem.path, problem.message)
        metadata = item.get("@metadata")
        extensions = metadata.get("extensions") if is_record(metadata) else None
        keys: Iterable[object] = extensions if is_record(extensions) else ()
        for key in keys:
            if not is_identifier(str(key)):
                self.report(pointer(f"{path}/@metadata/extensions", key), "not an id")
        identifier = item.get("id")
        if not isinstance(identifier, str):
            return None
        if not is_identifier(identifier):
            self.report(f"{path}/id", f"the id {identifier} is not an identifier")
        return _Node(identifier, "" if rules is None else str(kind), path, self.kids)

    def placed(self, child: _Node, parent: str) -> None:
        rules = self.rules_of(child.type)
        parents = () if rules is None else rules.allowed_parents
        if parents and parent != "" and parent not in parents:
            message = f"{child.type} cannot be placed under {parent}"
            self.report(child.path, message, "UNALLOWED_PARENT")

    def tree(self, nodes: dict[str, _Node], path: str) -> None:
        """Integrity: one root, resolved references, nesting rules, no cycle, all reachable."""
        root = nodes.get("root")
        if root is None:
            self.report(path, "no component has the id root")
            return
        self.placed(root, "Surface")
        for parent in nodes.values():
            rules = self.rules_of(parent.type)
            allowed = () if rules is None else rules.allowed_children
            for kid, at in parent.kids:
                child = nodes.get(kid)
                if child is None:
                    self.report(at, f"no component has the id {kid}")
                else:
                    self.placed(child, parent.type)
                if child is not None and child.type and allowed and child.type not in allowed:
                    message = f"{parent.type} cannot contain {child.type}"
                    self.report(at, message, "UNALLOWED_CHILD")
        open_: dict[str, bool] = {root.id: True}
        stack = [(root, iter(root.kids))]
        while stack:
            node, kids = stack[-1]
            reference = next(kids, None)
            if reference is None:
                open_[node.id] = False
                stack.pop()
                continue
            kid, at = reference
            if open_.get(kid):
                self.report(at, f"a cycle: {kid} contains itself")
            elif kid in nodes and kid not in open_:
                open_[kid] = True
                stack.append((nodes[kid], iter(nodes[kid].kids)))
        for node in nodes.values():
            if node.id not in open_:
                self.report(node.path, f"{node.id} is not reachable from root")

    def payload(self, value: object) -> None:
        """Check the envelope, then each component, then the integrity of the tree."""
        place = not_json_at(value)
        if place is not None:
            self.report(place, "not JSON data nested at most 64 deep")
            return
        operations = value.get("a2ui_operations") if is_record(value) else None
        message = operations[0] if is_list(operations) and operations else None
        create = message.get("createSurface") if is_record(message) else None
        surface_id = create.get("surfaceId") if is_record(create) else None
        self.surface_id = surface_id if isinstance(surface_id, str) else None
        for problem in self.check(envelope(self.catalog.catalog_id), value, ""):
            self.report(problem.path, problem.message)
        if is_list(operations) and len(operations) != 1:
            self.report(
                "/a2ui_operations", "expected exactly one message, with one complete createSurface"
            )
        components = create.get("components") if is_record(create) else None
        path = "/a2ui_operations/0/createSurface/components"
        if not is_list(components):
            return
        nodes: dict[str, _Node] = {}
        for index, item in enumerate(components):
            node = self.component(item, pointer(path, index))
            if node is not None and node.id in nodes:
                self.report(f"{node.path}/id", "not unique")
            elif node is not None:
                nodes[node.id] = node
        self.tree(nodes, path)


def _text(value: object) -> str:
    """`JSON.stringify(value)`, for the JSON data of a catalogue."""
    return json_text(value) if is_json(value) else js_string(value)


def _string(value: object) -> str:
    """`String(value)`, where an absent value is `undefined`."""
    return "undefined" if value is _ABSENT else js_string(value)


def check_payload(catalog: Catalog, value: object) -> list[A2uiError]:
    """Return the errors of a tool output `{ a2ui_operations }` against the catalogue.

    Paths are from the output. Never raises: a value that is not JSON, or cannot be read, is an
    error.
    """
    checker = _Checker(catalog)
    try:
        checker.payload(value)
    except Exception:  # whatever a hostile value raises while it is read is an error of the value
        checker.report("", "the value cannot be read")
    return checker.errors


def check_messages(*, catalog: Catalog, payload: object) -> list[A2uiError]:
    """Return the errors of an `a2ui_operations` list against the catalogue, empty when it is valid.

    A valid list holds exactly one `version: "1.0"` message with one complete `createSurface` whose
    `catalogId` is the catalogue's. Never raises, whatever the value.
    """
    prefix = len("/a2ui_operations")
    return [
        A2uiError(
            code=error.code,
            path=error.path[prefix:],
            message=error.message,
            surface_id=error.surface_id,
        )
        for error in check_payload(catalog, {"a2ui_operations": payload})
    ]
