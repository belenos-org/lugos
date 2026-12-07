# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/usage/type-a-store-adapter-as-a-managed-store.test.ts
"""Type a store adapter as a managed store.

Task: type your own database adapter as a managed store, so that it fits wherever a core store goes
and also deletes, prunes and lists its records under a tenant scope. The type checks are pyright's,
on the assignments below.
"""

from collections.abc import Sequence
from typing import Literal

from lugos.core import (
    ApprovalStore,
    ConversationStore,
    Elicitation,
    JsonValue,
    RunStore,
    SerializedRunState,
)
from lugos.governance import (
    ApprovalRecordOf,
    ApprovalWriteOf,
    Lifecycle,
    ListPage,
    ListQuery,
    ManagedApprovalStore,
    ManagedApprovalStoreOf,
    ManagedConversationStore,
    ManagedRunStore,
    ManagedRunStoreOf,
    PruneQuery,
    RecordLabels,
    RunClaimOf,
    RunRecordOf,
    RunWriteOf,
    Scope,
    StoredRunOf,
    StoreSummary,
)
from lugos.hitl import memory_approval_store, memory_run_store
from lugos.testing import OfflineAsyncTestCase, memory_conversation_store


async def sweep(store: Lifecycle, before: int, scope: Scope | None = None) -> list[str]:
    """Delete every record last written before `before`, one page of 100 at a time."""
    deleted: list[str] = []
    query: PruneQuery = {"before": before, "limit": 100}
    while True:
        page = await store.prune(query, scope=scope)
        deleted.extend(page)
        if len(page) < 100:
            return deleted


async def list_all(
    store: Lifecycle, filters: ListQuery, scope: Scope | None = None
) -> list[StoreSummary]:
    """Return every summary a list returns, page after page."""
    items: list[StoreSummary] = []
    page: ListPage = await store.list({**filters, "limit": 2}, scope=scope)
    items.extend(page["items"])
    while "cursor" in page:
        page = await store.list({**filters, "limit": 2, "cursor": page["cursor"]}, scope=scope)
        items.extend(page["items"])
    return items


def as_core(
    runs: ManagedRunStore, approvals: ManagedApprovalStore, conversations: ManagedConversationStore
) -> tuple[RunStore, ApprovalStore, ConversationStore]:
    """Return managed stores as core stores: pyright checks that each is assignable."""
    return runs, approvals, conversations


def sealed_state(record: RunRecordOf[JsonValue], write: RunWriteOf[JsonValue]) -> JsonValue:
    """Return the state slots of records with `JsonValue` slots: they hold any JSON."""
    return [record.state, write.state]


def kinds(
    stored: StoredRunOf[SerializedRunState],
    claim: RunClaimOf[JsonValue],
    asked: ApprovalRecordOf[Elicitation],
    written: ApprovalWriteOf[JsonValue],
) -> tuple[SerializedRunState, str, Elicitation | None, ApprovalRecordOf[JsonValue]]:
    """Return a slot or field of each generic record, as pyright types it."""
    return stored.state, claim.kind, asked.elicitation, written.record


class Records:
    """A stand-in for your adapter's lifecycle methods: five records, by id and write time."""

    def __init__(self) -> None:
        """Hold records a to e, written at 0, 10, 20, 30 and 40."""
        self.records = {id: at * 10 for at, id in enumerate("abcde")}

    async def delete(self, id: str, *, scope: Scope | None = None) -> Literal["ok", "missing"]:
        """Delete one record."""
        return "ok" if self.records.pop(id, None) is not None else "missing"

    async def prune(self, query: PruneQuery, *, scope: Scope | None = None) -> Sequence[str]:
        """Delete the records written before `before`, at most `limit`."""
        old = [id for id, at in self.records.items() if at < query["before"]]
        deleted = old[: query.get("limit", 1_000)]
        for id in deleted:
            del self.records[id]
        return deleted

    async def list(self, query: ListQuery, *, scope: Scope | None = None) -> ListPage:
        """Return one page of summaries after the cursor."""
        ids = list(self.records)
        start = ids.index(query["cursor"]) + 1 if "cursor" in query else 0
        limit = query["limit"]
        labels: RecordLabels = {}
        items: list[StoreSummary] = [
            {"id": id, "updated_at": self.records[id], "labels": labels}
            for id in ids[start : start + limit]
        ]
        if start + limit < len(ids) and items:
            return {"items": items, "cursor": items[-1]["id"]}
        return {"items": items}


class TypeAStoreAdapterAsAManagedStoreTest(OfflineAsyncTestCase):
    """Type a store adapter as a managed store."""

    async def test_types(self) -> None:
        """given the managed store types, when an adapter is typed with them, then it is
        assignable to its core port, and its generic slots hold sealed JSON
        """
        core = as_core(memory_run_store(), memory_approval_store(), memory_conversation_store())
        self.assertEqual(len(core), 3)
        scope: Scope = {"tenant": "A", "labels": {"subject": "u1"}}
        self.assertEqual(scope.get("labels"), {"subject": "u1"})
        # With `JsonValue` slots an adapter keeps any JSON there: what an encrypting wrapper needs.
        sealed_runs: ManagedRunStoreOf[JsonValue] = memory_run_store(opaque=True)
        sealed_approvals: ManagedApprovalStoreOf[JsonValue, JsonValue] = memory_approval_store(
            opaque=True
        )
        self.assertIsNone(await sealed_runs.load("none"))
        self.assertIsNone(await sealed_approvals.load_run("none"))
        self.assertEqual(sealed_state.__name__, "sealed_state")
        self.assertEqual(kinds.__name__, "kinds")

    async def test_sweep(self) -> None:
        """given a store of five ended records, when the caller sweeps and lists it, then prune is
        called until a page comes back short and list follows the cursor to the end
        """
        store: Lifecycle = Records()

        self.assertEqual(
            [item["id"] for item in await list_all(store, {"limit": 2})], list("abcde")
        )
        self.assertEqual(await sweep(store, 25, {"tenant": "A"}), ["a", "b", "c"])
        self.assertEqual(await store.delete("d"), "ok")
        self.assertEqual(await store.delete("d"), "missing")
        after = await list_all(store, {"limit": 2, "updated_after": 0})
        self.assertEqual([item["id"] for item in after], ["e"])
