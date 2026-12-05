# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/check-a-vector-port-with-the-contract.test.ts
"""Task: check a vector store adapter with vector_port_contract before an agent retrieves through
it (docs/guides/testing.md, "The steps", step 5).

`make_port()` returns a fresh, empty port of 3-dimensional vectors. memory_vector_port passes;
each broken port below fails the case that names its bug.
"""

import asyncio
from collections.abc import Sequence

from lugos.core import Filter, FilterClause, VectorHit, VectorRecord
from lugos.testing import (
    ContractCase,
    OfflineAsyncTestCase,
    memory_vector_port,
    vector_port_contract,
)


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Run every case and return the names of those that raised."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class Wrapped:
    """A port that delegates to a memory port; each broken port below overrides one method."""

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


class Merging(Wrapped):
    """Merges the clauses into one mapping, so a later clause replaces an earlier key."""

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Query with the merged clause."""
        merged: dict[str, str | int | float | bool | None] = {}
        for clause in filter:
            merged.update(clause)
        one: FilterClause = merged
        return await self.inner.query(vector, top_k, [one])


class Upserting(Wrapped):
    """Upserts the new chunks before it prunes the old ones."""

    def __init__(self) -> None:
        """Wrap a fresh memory port, and remember each document's chunks."""
        super().__init__()
        self.held: dict[str, Sequence[VectorRecord]] = {}

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Write the old chunks the new ones lack beside the new ones, then the new ones alone."""
        new_ids = {chunk.id for chunk in chunks}
        kept = [old for old in self.held.get(document_id, ()) if old.id not in new_ids]
        self.held[document_id] = chunks
        await self.inner.replace_document(document_id, fingerprint, [*kept, *chunks])
        await asyncio.sleep(0)
        await self.inner.replace_document(document_id, fingerprint, chunks)


class Unbounded(Wrapped):
    """Ignores `top_k`."""

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Query with a large bound."""
        return await self.inner.query(vector, 1_000, filter)


class MemoryVectorPortTest(OfflineAsyncTestCase):
    """given memoryVectorPort, when each contract case is registered as a test, then each
    passes
    """

    async def run_case(self, name: str) -> None:
        """Run the case named `name` against memory_vector_port."""
        cases = {case.name: case for case in vector_port_contract(memory_vector_port)}
        await cases[name].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        for case in vector_port_contract(memory_vector_port):
            with self.subTest(case.name):
                await case.run()

    async def test_every_clause(self) -> None:
        """filter: a query returns only hits whose metadata satisfies every clause"""
        await self.run_case(
            "filter: a query returns only hits whose metadata satisfies every clause"
        )

    async def test_conflicting(self) -> None:
        """filter: conflicting clauses on one key return nothing"""
        await self.run_case("filter: conflicting clauses on one key return nothing")

    async def test_missing_key(self) -> None:
        """filter: a missing key never matches, not even null, and values compare strictly"""
        await self.run_case(
            "filter: a missing key never matches, not even null, and values compare strictly"
        )

    async def test_replace(self) -> None:
        """replaceDocument: the old chunks disappear and the new ones appear together"""
        await self.run_case(
            "replaceDocument: the old chunks disappear and the new ones appear together"
        )

    async def test_fingerprint(self) -> None:
        """fingerprint: is the last one stored, and undefined for an unknown or deleted
        document
        """
        await self.run_case(
            "fingerprint: is the last one stored, and undefined for an unknown or deleted document"
        )

    async def test_delete(self) -> None:
        """deleteDocument: removes every chunk of the document, and only those"""
        await self.run_case("deleteDocument: removes every chunk of the document, and only those")

    async def test_query(self) -> None:
        """query: returns at most topK hits, filtered first, by similarity descending, equal
        similarities by id
        """
        await self.run_case(
            "query: returns at most topK hits, filtered first, by similarity descending, equal"
            " similarities by id"
        )


class CheckAVectorPortWithTheContractTest(OfflineAsyncTestCase):
    """Check a vector port with the contract."""

    async def test_merging_port(self) -> None:
        """FR-R6: given vectorPortContract, when it runs against memoryVectorPort and a planted
        port that merges filters, then the first passes and the planted port fails the filter
        case
        """
        cases = vector_port_contract(memory_vector_port)
        self.assertGreaterEqual(len(cases), 6)
        self.assertEqual(await failing(cases), [])

        failed = await failing(vector_port_contract(Merging))
        self.assertEqual(len(failed), 1)
        self.assertRegex(failed[0], r"^filter: .*conflicting")

    async def test_upserting_port(self) -> None:
        """given a port that upserts the new chunks before it prunes the old ones, when a query
        runs during replaceDocument, then it sees a mix of both versions and the replaceDocument
        case fails
        """
        self.assertEqual(
            await failing(vector_port_contract(Upserting)),
            ["replaceDocument: the old chunks disappear and the new ones appear together"],
        )

    async def test_unbounded_port(self) -> None:
        """given a port that ignores topK, when the contract runs, then the query case fails"""
        failed = await failing(vector_port_contract(Unbounded))
        self.assertEqual(len(failed), 1)
        self.assertRegex(failed[0], r"^query: returns at most topK hits")
