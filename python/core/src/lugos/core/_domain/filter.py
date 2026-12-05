# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Metadata filters, and the one rule that checks them."""

from collections.abc import Mapping, Sequence
from typing import TypeAlias

from .json import JsonValue

FilterClause: TypeAlias = Mapping[str, str | int | float | bool | None]
"""Equality conditions on metadata keys: every key of the clause must hold."""

Filter: TypeAlias = Sequence[FilterClause]
"""A list of clauses that must all hold."""


def _strictly_equal(value: JsonValue, wanted: str | int | float | bool | None) -> bool:
    """ECMAScript's `===` on JSON values: a boolean is never a number, and 1 equals 1.0."""
    if isinstance(value, bool) or isinstance(wanted, bool):
        return value is wanted
    if isinstance(value, (int, float)) and isinstance(wanted, (int, float)):
        return value == wanted
    return type(value) is type(wanted) and value == wanted


def matches_filter(metadata: Mapping[str, JsonValue], filter: Filter) -> bool:
    """Return whether `metadata` satisfies every clause of `filter`.

    A clause holds when, for each of its keys, the metadata has that key with a strictly equal
    value: a boolean is never a number. A missing key never matches, not even `None`; an empty
    filter or clause holds.
    """
    return all(
        key in metadata and _strictly_equal(metadata[key], wanted)
        for clause in filter
        for key, wanted in clause.items()
    )
