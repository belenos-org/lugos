# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/contracts/store-cases.test.ts
"""The cases of approval_store_contract, vector_port_contract, conversation_store_contract and
run_store_contract: a planted store or port fails the case that names its violation.

These guard the contract suites themselves; how an adapter author uses them is in tests/usage/.
"""

import asyncio
import json
import re
from collections.abc import Callable, Sequence
from dataclasses import replace

from lugos.core import (
    ApprovalRecord,
    ApprovalStore,
    ApprovalUpdate,
    ApprovalWrite,
    ConversationExchange,
    ConversationStore,
    Filter,
    JournalEntry,
    RunClaim,
    RunRecord,
    SerializedRunState,
    VectorHit,
    VectorPort,
    VectorRecord,
)
from lugos.testing import (
    ContractCase,
    MemoryConversationStore,
    OfflineAsyncTestCase,
    ScopeShape,
    approval_store_contract,
    conversation_store_contract,
    fixed_clock,
    memory_vector_port,
    run_store_contract,
    vector_port_contract,
)

from ..support.approval_stores import MapApprovalStore
from ..support.stores import PLANTED_RUN_STORES, MapRunStore


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Return the names of the failing cases."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


PLANTED = ApprovalRecord(
    request_id="planted",
    run_id="planted",
    assignees=(),
    created_at=0,
    expires_at=0,
    status="pending",
    version=0,
)


class OverwritingPut(MapApprovalStore):
    """Overwrites an existing record and answers ok."""

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store the record whatever is stored."""
        self.records[record.request_id] = record
        return ApprovalWrite(kind="ok", record=record)


class KeepsVersion(MapApprovalStore):
    """Applies an answer without incrementing the version it returns."""

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Answer, then give the record back at the old version."""
        written = await super().answer(request_id, version, update)
        if written is None or written.kind != "ok":
            return written
        return ApprovalWrite(kind="ok", record=replace(written.record, version=version))


class ConflictForMissing(MapApprovalStore):
    """Answers conflict for an unknown request id."""

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Answer, or a conflict with a planted record."""
        written = await super().answer(request_id, version, update)
        return ApprovalWrite(kind="conflict", record=PLANTED) if written is None else written


class SavesOnce(MapApprovalStore):
    """Keeps the first state saved of a run."""

    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Save only a new run."""
        if await self.load_run(run_id) is None:
            await super().save_run(run_id, state)


class ClaimsAgain(MapApprovalStore):
    """Claims a run at its version whether or not it is claimed."""

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim without looking at the claim."""
        run = await self.load_run(run_id)
        if run is None:
            return None
        if run.version != version:
            return RunClaim(kind="conflict", run=run)
        return RunClaim(kind="ok", run=replace(run, claimed=True))


class ReversedPending(MapApprovalStore):
    """Lists pending records newest first."""

    async def pending_for(self, assignee: str | None = None) -> Sequence[ApprovalRecord]:
        """List them in reverse."""
        return list(reversed(await super().pending_for(assignee)))


class EmptyForRun(MapApprovalStore):
    """Lists no record of any run."""

    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """List nothing."""
        return []


CASES: list[tuple[str, Callable[[], ApprovalStore]]] = [
    (
        "put: stores a new record, and returns conflict with the stored record for an existing"
        " requestId, without overwriting it",
        OverwritingPut,
    ),
    (
        "answer: with the current version, applies the update and increments the version",
        KeepsVersion,
    ),
    ("answer: an unknown requestId returns missing", ConflictForMissing),
    (
        "saveRun: loadRun returns the latest state, unclaimed, with a new version on each save",
        SavesOnce,
    ),
    (
        "claimRun: a second claimRun on the same version returns conflict, and an unknown run"
        " returns missing",
        ClaimsAgain,
    ),
    (
        "pendingFor: lists pending records by createdAt, for one assignee or all, expired or not",
        ReversedPending,
    ),
    ("forRun: lists every record of the run, and only those", EmptyForRun),
]


class ApprovalStoreContractCasesTest(OfflineAsyncTestCase):
    """approvalStoreContract."""

    async def test_planted_stores(self) -> None:
        """fails "%s" for a store that breaks it"""
        for name, make_store in CASES:
            with self.subTest(name):
                self.assertIn(name, await failing(approval_store_contract(make_store)))


class Wrapped:
    """A port that delegates to a memory port; each planted port overrides one method."""

    def __init__(self) -> None:
        """Wrap a fresh memory port."""
        self.inner = memory_vector_port()

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Delegate."""
        await self.inner.replace_document(document_id, fingerprint, chunks)

    async def fingerprint(self, document_id: str) -> str | None:
        """Delegate."""
        return await self.inner.fingerprint(document_id)

    async def delete_document(self, document_id: str) -> None:
        """Delegate."""
        await self.inner.delete_document(document_id)

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Delegate."""
        return await self.inner.query(vector, top_k, filter)


class FirstClauseOnly(Wrapped):
    """Queries with the first clause only."""

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Drop every clause but the first."""
        return await self.inner.query(vector, top_k, filter[:1])


class DroppingNone(Wrapped):
    """Drops the keys whose value is None."""

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Query without the None values."""
        kept = [
            {key: value for key, value in clause.items() if value is not None} for clause in filter
        ]
        return await self.inner.query(vector, top_k, kept)


class ComparingLoosely(Wrapped):
    """Compares values with Python's `==`, for which `True == 1` and `False == 0`."""

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Query unfiltered, then keep the best hits whose values are `==` to the clauses'."""
        return [
            hit
            for hit in await self.inner.query(vector, 1_000, [])
            if all(
                key in hit.metadata and hit.metadata[key] == value
                for clause in filter
                for key, value in clause.items()
            )
        ][:top_k]


class DeletingThenInserting(Wrapped):
    """Deletes, then inserts on a later turn of the event loop: a concurrent query sees neither."""

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Delete, yield, insert."""
        await self.inner.delete_document(document_id)
        await asyncio.sleep(0)
        await self.inner.replace_document(document_id, fingerprint, chunks)


class KeepingPrints(Wrapped):
    """Keeps fingerprints apart, and never forgets one."""

    def __init__(self) -> None:
        """Wrap a fresh memory port."""
        super().__init__()
        self.prints: dict[str, str] = {}

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Remember the fingerprint, then delegate."""
        self.prints[document_id] = fingerprint
        await self.inner.replace_document(document_id, fingerprint, chunks)

    async def fingerprint(self, document_id: str) -> str | None:
        """Return the remembered fingerprint."""
        return self.prints.get(document_id)


class NotDeleting(Wrapped):
    """Deletes nothing."""

    async def delete_document(self, document_id: str) -> None:
        """Do nothing."""


class FilteringAfterTopK(Wrapped):
    """Takes the top_k best hits first, then filters them."""

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Query unfiltered, then filter the hits."""
        return [
            hit
            for hit in await self.inner.query(vector, top_k, [])
            if all(
                hit.metadata.get(key) == value for clause in filter for key, value in clause.items()
            )
        ]


PLANTED_PORTS: list[tuple[str, Callable[[], VectorPort]]] = [
    ("filter: a query returns only hits whose metadata satisfies every clause", FirstClauseOnly),
    (
        "filter: a missing key never matches, not even null, and values compare strictly",
        DroppingNone,
    ),
    (
        "filter: a missing key never matches, not even null, and values compare strictly",
        ComparingLoosely,
    ),
    (
        "replaceDocument: the old chunks disappear and the new ones appear together",
        DeletingThenInserting,
    ),
    (
        "fingerprint: is the last one stored, and undefined for an unknown or deleted document",
        KeepingPrints,
    ),
    ("deleteDocument: removes every chunk of the document, and only those", NotDeleting),
    (
        "query: returns at most topK hits, filtered first, by similarity descending, equal"
        " similarities by id",
        FilteringAfterTopK,
    ),
]


class VectorPortContractTest(OfflineAsyncTestCase):
    """vector_port_contract."""

    async def test_planted_ports(self) -> None:
        """fails "%s" for a port that breaks it"""
        for name, make_port in PLANTED_PORTS:
            with self.subTest(name):
                self.assertIn(name, await failing(vector_port_contract(make_port)))


class ReversedLoad(MemoryConversationStore):
    """Loads the exchanges newest first."""

    async def load(
        self, conversation_id: str, last: int, *, scope: ScopeShape | None = None
    ) -> Sequence[ConversationExchange]:
        """Load in reverse."""
        return list(reversed(await super().load(conversation_id, last, scope=scope)))


class TextOutput(MemoryConversationStore):
    """Stores a JSON output as its text."""

    async def load(
        self, conversation_id: str, last: int, *, scope: ScopeShape | None = None
    ) -> Sequence[ConversationExchange]:
        """Load each output that is not a string as JSON text."""
        return [
            exchange
            if isinstance(exchange.output, str)
            else replace(exchange, output=json.dumps(exchange.output))
            for exchange in await super().load(conversation_id, last, scope=scope)
        ]


class IgnoresLast(MemoryConversationStore):
    """Loads every exchange, whatever `last`."""

    async def load(
        self, conversation_id: str, last: int, *, scope: ScopeShape | None = None
    ) -> Sequence[ConversationExchange]:
        """Load the last 1,000."""
        return await super().load(conversation_id, 1_000, scope=scope)


class OneConversation(MemoryConversationStore):
    """Appends every exchange to one conversation."""

    async def append(
        self,
        conversation_id: str,
        exchange: ConversationExchange,
        *,
        scope: ScopeShape | None = None,
    ) -> None:
        """Append to `one`."""
        await super().append("one", exchange, scope=scope)


class FallsBack(MemoryConversationStore):
    """Loads `conv-1` for an unknown id."""

    async def load(
        self, conversation_id: str, last: int, *, scope: ScopeShape | None = None
    ) -> Sequence[ConversationExchange]:
        """Load, or `conv-1`."""
        exchanges = await super().load(conversation_id, last, scope=scope)
        return exchanges if exchanges else await super().load("conv-1", last, scope=scope)


def planted(store: type[MemoryConversationStore]) -> Callable[[], ConversationStore]:
    """Return a factory of the planted store, over a clock that reads 0."""

    def make() -> ConversationStore:
        return store(fixed_clock(0))

    return make


CONVERSATION_CASES: list[tuple[str, Callable[[], ConversationStore]]] = [
    ("load: returns the exchanges whole, in append order", planted(ReversedLoad)),
    ("load: returns the exchanges whole, in append order", planted(TextOutput)),
    ("load: returns the last `last` exchanges, in append order", planted(IgnoresLast)),
    (
        "load: ids are isolated: each id returns only the exchanges appended to it",
        planted(OneConversation),
    ),
    (
        "load: an unknown id returns [], in an empty store and beside other conversations",
        planted(FallsBack),
    ),
]


class ConversationStoreContractCasesTest(OfflineAsyncTestCase):
    """conversationStoreContract"""

    async def test_planted_stores(self) -> None:
        """fails "%s" for a store that breaks it"""
        for name, make_store in CONVERSATION_CASES:
            with self.subTest(name):
                self.assertIn(name, await failing(conversation_store_contract(make_store)))


RULES = {
    "create": "create: stores a new record, which load returns whole",
    "acquire": "acquire: with the current version and a free or expired lease",
    "compare_and_set": "acquire: compare-and-set: a live lease or a stale version",
    "fencing": "write: fencing: after a takeover",
    "ended": "ended: an ended record never changes",
    "journal": "write: a journal entry replaces the one with the same key",
    "concurrent": "write: concurrent writes of distinct journal entries",
}

RUN_CASES = [
    ("createOverwrites", RULES["create"]),
    ("acquireIgnoresLiveLease", RULES["compare_and_set"]),
    ("acquireIgnoresStaleVersion", RULES["compare_and_set"]),
    ("acquireEnded", RULES["ended"]),
    ("acquireKeepsVersion", RULES["acquire"]),
    ("writeIgnoresFencing", RULES["fencing"]),
    ("writeChangesEnded", RULES["ended"]),
    ("appendsEntries", RULES["journal"]),
    ("dropsOutcome", RULES["journal"]),
    ("dropsAttempt", RULES["journal"]),
    ("readsModifiesWrites", RULES["concurrent"]),
]


class Entry(JournalEntry):
    """A journal entry of another class than the port's, which JSON data cannot carry."""


class ClassInstances(MapRunStore):
    """Loads a journal whose plain entries are instances of `Entry`."""

    async def load(self, run_id: str) -> RunRecord | None:
        """Load, then replace each entry with no outcome and no attempt."""
        record = await super().load(run_id)
        if record is None:
            return None
        journal = tuple(
            Entry(key=entry.key) if entry.outcome is None and entry.attempt is None else entry
            for entry in record.journal
        )
        return replace(record, journal=journal)


class RunStoreContractCasesTest(OfflineAsyncTestCase):
    """runStoreContract"""

    async def test_planted_stores(self) -> None:
        """fails the case for %s"""
        for plant, prefix in RUN_CASES:
            with self.subTest(plant):
                failed = await failing(run_store_contract(PLANTED_RUN_STORES[plant]))
                self.assertTrue(any(re.match(re.escape(prefix), name) for name in failed), failed)

    async def test_class_instances(self) -> None:
        """fails the create case for a store whose loaded journal holds class instances, which
        JSON data cannot hold
        """
        failed = await failing(run_store_contract(ClassInstances))
        self.assertEqual(len(failed), 1)
        self.assertTrue(failed[0].startswith(RULES["create"]), failed)
