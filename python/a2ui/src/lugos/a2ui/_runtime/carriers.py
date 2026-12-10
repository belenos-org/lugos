# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Where a payload meets the runtime (ADR 0006, section 6).

A tool's output validator, and the AG-UI activity that carries a valid surface to the client.
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal, TypeAlias, TypeGuard

from lugos.core import AgentEvent, Invalid, Issue, JsonValue, ToolResultReported, Valid

from .._domain.catalog import Catalog
from .._domain.json import is_record
from .._domain.messages import check_payload

A2uiPayload: TypeAlias = dict[str, JsonValue]
"""A tool output that carries one A2UI surface: `{"a2ui_operations": [...]}`."""


@dataclass(frozen=True, slots=True, kw_only=True)
class A2uiActivity:
    """An activity snapshot carrying a valid surface, in the `@ag-ui/a2ui-middleware` convention."""

    message_id: str
    content: A2uiPayload
    activity_type: Literal["a2ui-surface"] = "a2ui-surface"
    replace: Literal[True] = True


def _is_payload(value: object, catalog: Catalog) -> TypeGuard[A2uiPayload]:
    return is_record(value) and not check_payload(catalog, value)


def a2ui_payload(*, catalog: Catalog) -> Callable[[object], Valid[A2uiPayload] | Invalid]:
    """Return a validator of `{"a2ui_operations": [...]}`, usable as a `define_tool` output.

    Each error becomes an issue whose message starts with its path, so an invalid interface goes
    back to the model as `output_invalid`, and the model can repair it. It is a core `Validator`.
    """

    def validate(value: object) -> Valid[A2uiPayload] | Invalid:
        if _is_payload(value, catalog):
            return Valid(value=value)
        errors = check_payload(catalog, value)
        return Invalid(issues=tuple(Issue(message=f"{e.path or '/'}: {e.message}") for e in errors))

    return validate


def a2ui_activity(*, catalog: Catalog) -> Callable[[AgentEvent], A2uiActivity | None]:
    """Return the `activities` function of an AG-UI handler.

    A `tool.result` of kind `value` whose output is a valid `{"a2ui_operations": [...]}` becomes a
    replacing `a2ui-surface` snapshot; anything else gives None.
    """

    def activity(event: AgentEvent) -> A2uiActivity | None:
        if not isinstance(event, ToolResultReported) or event.result.kind != "value":
            return None
        output = event.result.output
        if not _is_payload(output, catalog):
            return None
        content: A2uiPayload = {"a2ui_operations": output["a2ui_operations"]}
        return A2uiActivity(message_id=f"a2ui-surface-{event.result.call_id}", content=content)

    return activity
