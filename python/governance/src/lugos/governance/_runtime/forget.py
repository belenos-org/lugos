# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Erasure by subject (ADR 0017, sections 3 and 4): every record whose labels match.

Runs first, then approvals, then conversations, so that no decided request can be decided again.
"""

from collections.abc import Sequence
from dataclasses import dataclass

from lugos.core import LugosConfigError

from .._domain.stores import ListQuery, RecordLabels, Scope
from .managed import Lifecycle


@dataclass(frozen=True, slots=True, kw_only=True)
class ForgetStores:
    """The managed stores `forget` deletes from; each is optional."""

    runs: Lifecycle | None = None
    approvals: Lifecycle | None = None
    conversations: Lifecycle | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Forgotten:
    """The ids `forget` deleted, per kind."""

    runs: Sequence[str]
    approvals: Sequence[str]
    conversations: Sequence[str]


async def _sweep(store: Lifecycle | None, labels: RecordLabels, scope: Scope | None) -> list[str]:
    deleted: list[str] = []
    cursor: str | None = None
    while store is not None:
        query: ListQuery = {"limit": 1_000, "labels": labels}
        if cursor is not None:
            query["cursor"] = cursor
        page = await store.list(query, scope=scope)
        for item in page["items"]:
            if await store.delete(item["id"], scope=scope) == "ok":
                deleted.append(item["id"])
        cursor = page.get("cursor")
        if cursor is None:
            break
    return deleted


async def forget(
    stores: ForgetStores, *, labels: RecordLabels, scope: Scope | None = None
) -> Forgotten:
    """Delete every record of `stores` whose labels include `labels`, under `scope`.

    Runs first, then approvals, then conversations. Empty `labels` raise `LugosConfigError`, so
    that a forgotten argument never erases a tenant. It is not atomic with runs in flight.
    """
    if not labels:
        raise LugosConfigError("forget needs record labels: empty labels match every record")
    runs = await _sweep(stores.runs, labels, scope)
    approvals = await _sweep(stores.approvals, labels, scope)
    conversations = await _sweep(stores.conversations, labels, scope)
    return Forgotten(runs=runs, approvals=approvals, conversations=conversations)
