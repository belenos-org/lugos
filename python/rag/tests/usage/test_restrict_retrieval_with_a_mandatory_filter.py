# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/rag/test/usage/restrict-retrieval-with-a-mandatory-filter.test.ts
"""Task: make sure a retrieval only ever returns passages the user may read.

The guide builds a mandatory filter from the run's context, the caller's workspace:
https://github.com/belenos-org/lugos/blob/main/docs/guides/rag.md#the-steps
These tests show that the filter holds even when the vector store ignores it, when the caller
adds clauses, when the filter object changes later, and when the context is missing.
"""

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from lugos.core import (
    Filter,
    FilterClause,
    JsonValue,
    LugosConfigError,
    VectorHit,
    VectorRecord,
)
from lugos.rag import MandatoryFilter, retriever
from lugos.testing import OfflineAsyncTestCase, hash_embedder, seeded_random


class StoreIgnoringFilters:
    """A faulty vector store adapter: it ignores the filter and `top_k`, and records each filter."""

    def __init__(self, hits: Sequence[VectorHit]) -> None:
        """Keep the hits."""
        self.hits = hits
        self.filters: list[list[dict[str, str | int | float | bool | None]]] = []

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Store nothing."""

    async def fingerprint(self, document_id: str) -> str | None:
        """Know nothing."""
        return None

    async def delete_document(self, document_id: str) -> None:
        """Delete nothing."""

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Record the filter, as plain lists and mappings, and return every hit."""
        self.filters.append([dict(clause) for clause in filter])
        return self.hits


embedder = hash_embedder(8)


def holds(metadata: Mapping[str, JsonValue], filter: Sequence[FilterClause]) -> bool:
    """Return whether the rule holds, written out.

    Every key of every clause is a key of the metadata, with a strictly equal value: a boolean is
    never equal to a number.
    """
    return all(
        key in metadata and type(metadata[key]) is type(value) and metadata[key] == value
        for clause in filter
        for key, value in clause.items()
    )


@dataclass(frozen=True)
class Tenant:
    """The caller, from the application's authentication."""

    tenant: str


def by_tenant(context: object) -> Filter:
    """Return the caller's tenant clause."""
    assert isinstance(context, Tenant)
    return [{"tenant": context.tenant}]


class RestrictRetrievalWithAMandatoryFilterTest(OfflineAsyncTestCase):
    """Restrict retrieval with a mandatory filter."""

    async def test_seeded_cases(self) -> None:
        """FR-R1: given 500 seeded cases of mandatory and caller filters (conflicting keys,
        __proto__, missing keys, null values) over a vector port that ignores filters, and an
        empty mandatory filter, when the retriever runs or is created, then every returned passage
        satisfies every mandatory clause and the empty mandatory filter throws LugosConfigError
        """
        random = seeded_random(20261130)
        keys = ["status", "tenant", "__proto__", "lang"]
        values: list[str | int | bool | None] = ["published", "draft", None, 0, False]

        def clause() -> FilterClause:
            return {random.pick(keys): random.pick(values) for _ in range(random.int(1, 2))}

        leaks: list[str] = []
        misrouted: list[str] = []
        offered = 0
        returned = 0

        for index in range(500):
            hits: list[VectorHit] = []
            for at in range(12):
                metadata: dict[str, JsonValue] = {
                    key: random.pick(values) for key in keys if random.next() < 0.8
                }
                hits.append(
                    VectorHit(
                        id=f"doc-{at}#0",
                        document_id=f"doc-{at}",
                        content=f"Passage {at}.",
                        metadata=metadata,
                        similarity=random.next(),
                    )
                )
            mandatory = [clause() for _ in range(random.int(1, 2))]
            filter = [clause() for _ in range(random.int(0, 2))]
            vectors = StoreIgnoringFilters(hits)
            search = retriever(
                embedder=embedder,
                vectors=vectors,
                mandatory_filter=mandatory,
                top_k=random.int(1, 12),
            )

            passages = (await search.retrieve("Which passage?", filter=filter)).passages

            offered += len(
                [candidate for candidate in hits if not holds(candidate.metadata, mandatory)]
            )
            returned += len(passages)
            by_id = {candidate.id: candidate for candidate in hits}
            for passage in passages:
                source = by_id.get(passage.id)
                if source is None or not holds(source.metadata, mandatory):
                    leaks.append(f"case {index}: {passage.id} breaks {json.dumps(mandatory)}")
            # The store receives the mandatory clauses first, then the caller's, never merged.
            if json.dumps(vectors.filters[0]) != json.dumps([*mandatory, *filter]):
                misrouted.append(
                    f"case {index}: the store did not receive the concatenated clauses"
                )

        self.assertEqual(leaks, [])
        self.assertEqual(misrouted, [])
        self.assertGreater(offered, 500)  # the store did offer passages to leak
        self.assertGreater(returned, 50)  # and the retriever did return passages

        vectors = StoreIgnoringFilters([])
        with self.assertRaises(LugosConfigError):
            retriever(embedder=embedder, vectors=vectors, mandatory_filter=[], top_k=3)
        with self.assertRaises(LugosConfigError):
            retriever(embedder=embedder, vectors=vectors, mandatory_filter=[{}], top_k=3)

    async def test_filter_from_context(self) -> None:
        """given one retriever shared by all tenants, its mandatory filter computed from the
        caller's context, when tenants a, b and a again retrieve, then each gets only its own
        passages; without a context, or when the function returns an empty filter, the retrieval
        rejects with LugosConfigError
        """
        vectors = StoreIgnoringFilters(
            [
                VectorHit(
                    id="a#0",
                    document_id="a",
                    content="A.",
                    metadata={"tenant": "a"},
                    similarity=0.9,
                ),
                VectorHit(
                    id="b#0",
                    document_id="b",
                    content="B.",
                    metadata={"tenant": "b"},
                    similarity=0.8,
                ),
            ]
        )
        mandatory: MandatoryFilter = by_tenant
        search = retriever(embedder=embedder, vectors=vectors, mandatory_filter=mandatory, top_k=5)

        # One retriever for the whole application: each retrieval applies its own caller's filter.
        async def ids_for(tenant: str) -> list[str]:
            retrieval = await search.retrieve("Anything?", context=Tenant(tenant))
            return [passage.id for passage in retrieval.passages]

        self.assertEqual(await ids_for("a"), ["a#0"])
        self.assertEqual(await ids_for("b"), ["b#0"])
        self.assertEqual(await ids_for("a"), ["a#0"])

        with self.assertRaises(LugosConfigError):
            await search.retrieve("Anything?")
        nobody = retriever(
            embedder=embedder, vectors=vectors, mandatory_filter=lambda context: [], top_k=5
        )
        with self.assertRaises(LugosConfigError):
            await nobody.retrieve("Anything?", context=Tenant("a"))
        # The store saw each tenant's clause in turn; the failed retrievals queried nothing.
        self.assertEqual(vectors.filters, [[{"tenant": "a"}], [{"tenant": "b"}], [{"tenant": "a"}]])

    async def test_frozen_copy(self) -> None:
        """given a fixed mandatory filter whose object the application changes after creating the
        retriever, when it retrieves, then the retriever still applies the filter it was given
        """
        vectors = StoreIgnoringFilters(
            [
                VectorHit(
                    id="p#0",
                    document_id="p",
                    content="P.",
                    metadata={"status": "published"},
                    similarity=0.9,
                ),
                VectorHit(
                    id="d#0",
                    document_id="d",
                    content="D.",
                    metadata={"status": "draft"},
                    similarity=0.8,
                ),
            ]
        )
        clause: dict[str, str | int | float | bool | None] = {"status": "published"}
        filter = [clause]
        search = retriever(embedder=embedder, vectors=vectors, mandatory_filter=filter, top_k=5)

        clause["status"] = "draft"
        filter.append({"status": "draft"})
        passages = (await search.retrieve("Anything?")).passages

        self.assertEqual([passage.id for passage in passages], ["p#0"])
