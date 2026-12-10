# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.a2ui: the declarations of __all__, from pyright --createstub (FR-LANG16).

# A2uiActivity (lugos.a2ui._runtime.carriers)
@dataclass(frozen=True, slots=True, kw_only=True)
class A2uiActivity:
    """An activity snapshot carrying a valid surface, in the `@ag-ui/a2ui-middleware` convention."""
    message_id: str
    content: A2uiPayload
    activity_type: Literal["a2ui-surface"] = ...
    replace: Literal[True] = ...

# A2uiError (lugos.a2ui._domain.messages)
@dataclass(frozen=True, slots=True, kw_only=True)
class A2uiError:
    """One problem of a payload; `path` is a JSON Pointer into the checked value."""
    code: A2uiErrorCode
    path: str
    message: str
    surface_id: str | None = ...

# A2uiErrorCode (lugos.a2ui._domain.messages)
A2uiErrorCode: TypeAlias = Literal["VALIDATION_FAILED", "UNALLOWED_PARENT", "UNALLOWED_CHILD"]

# A2uiPayload (lugos.a2ui._runtime.carriers)
A2uiPayload: TypeAlias = dict[str, JsonValue]

# Catalog (lugos.a2ui._domain.catalog)
@dataclass(frozen=True, slots=True, kw_only=True)
class Catalog:
    """A closed catalogue, as `read_catalog` returns it."""
    catalog_id: str
    components: Mapping[str, CatalogComponent]
    defs: Mapping[str, JsonSchema]
    ...

# CatalogComponent (lugos.a2ui._domain.catalog)
@dataclass(frozen=True, slots=True, kw_only=True)
class CatalogComponent:
    """One component: its closed schema, implicit properties included, and its nesting rules.

    `allowed_parents` and `allowed_children` are empty when the catalogue sets no rule, as in A2UI.
    """
    schema: JsonSchema
    allowed_parents: tuple[str, ...]
    allowed_children: tuple[str, ...]
    ...

# a2ui_activity (lugos.a2ui._runtime.carriers)
def a2ui_activity(*, catalog: Catalog) -> Callable[[AgentEvent], A2uiActivity | None]:
    """Return the `activities` function of an AG-UI handler.

    A `tool.result` of kind `value` whose output is a valid `{"a2ui_operations": [...]}` becomes a
    replacing `a2ui-surface` snapshot; anything else gives None.
    """
    ...

# a2ui_payload (lugos.a2ui._runtime.carriers)
def a2ui_payload(*, catalog: Catalog) -> Callable[[object], Valid[A2uiPayload] | Invalid]:
    """Return a validator of `{"a2ui_operations": [...]}`, usable as a `define_tool` output.

    Each error becomes an issue whose message starts with its path, so an invalid interface goes
    back to the model as `output_invalid`, and the model can repair it. It is a core `Validator`.
    """
    ...

# check_messages (lugos.a2ui._domain.messages)
def check_messages(*, catalog: Catalog, payload: object) -> list[A2uiError]:
    """Return the errors of an `a2ui_operations` list against the catalogue, empty when it is valid.

    A valid list holds exactly one `version: "1.0"` message with one complete `createSurface` whose
    `catalogId` is the catalogue's. Never raises, whatever the value.
    """
    ...

# read_catalog (lugos.a2ui._domain.catalog)
def read_catalog(*, document: object) -> Catalog:
    """Read the application's closed catalogue, a JSON value it imports.

    Raises `LugosConfigError`, naming the place, for a catalogue outside the M3 scope: no string
    `catalogId`, a component without its `component` constant or named `Surface`, a `$ref` outside
    the document other than to a supported common type, a keyword outside the supported subset, a
    non-empty `functions`, or `allowedParents` or `allowedChildren` naming an unknown component.
    """
    ...
