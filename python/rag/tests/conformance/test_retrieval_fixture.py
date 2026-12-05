# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`conformance/fixtures/rag/retrieval.json`, reproduced (FR-LANG30, FR-LANG31).

`setup` gives the embedder's dimensions and the chunking; each indexing pass runs
`index_documents` over its documents on one memory vector port and holds its report and every
`replaceDocument` write (fingerprint, chunks, vectors); each query runs a retriever built from its
options over that port. Everything is compared in canonical JSON, byte for byte.
"""

import json
from collections.abc import Sequence
from pathlib import Path

from lugos.core import Filter, JsonValue, VectorHit, VectorPort, VectorRecord
from lugos.rag import (
    ChunkOptions,
    IndexReport,
    Retrieval,
    SourceDocument,
    index_documents,
    retriever,
)
from lugos.testing import OfflineAsyncTestCase, canonical, hash_embedder, memory_vector_port

FIXTURE = (
    Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "rag" / "retrieval.json"
)


class Recording:
    """A memory vector port that records each replacement in the reference's JSON form."""

    def __init__(self, port: VectorPort) -> None:
        """Wrap `port`."""
        self.port = port
        self.writes: list[JsonValue] = []

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Record, then replace."""
        records: list[JsonValue] = [
            {
                "id": chunk.id,
                "documentId": chunk.document_id,
                "content": chunk.content,
                "metadata": dict(chunk.metadata),
                "vector": [value for value in chunk.vector],
            }
            for chunk in chunks
        ]
        self.writes.append(
            {"documentId": document_id, "fingerprint": fingerprint, "chunks": records}
        )
        await self.port.replace_document(document_id, fingerprint, chunks)

    async def fingerprint(self, document_id: str) -> str | None:
        """Delegate."""
        return await self.port.fingerprint(document_id)

    async def delete_document(self, document_id: str) -> None:
        """Delegate."""
        await self.port.delete_document(document_id)

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Delegate."""
        return await self.port.query(vector, top_k, filter)


def document_of(value: JsonValue) -> SourceDocument:
    """Read a source document of the fixture."""
    assert isinstance(value, dict)
    metadata = value.get("metadata")
    return SourceDocument(
        document_id=str(value["documentId"]),
        text=str(value["text"]),
        metadata=metadata if isinstance(metadata, dict) else None,
    )


def report_json(report: IndexReport) -> JsonValue:
    """Return the reference's JSON form of an index report."""
    return {"indexed": list(report.indexed), "unchanged": list(report.unchanged)}


def retrieval_json(retrieval: Retrieval) -> JsonValue:
    """Return the reference's JSON form of a retrieval."""
    passages: list[JsonValue] = [
        {
            "id": passage.id,
            "documentId": passage.document_id,
            "content": passage.content,
            "similarity": passage.similarity,
            "source": dict(passage.source),
        }
        for passage in retrieval.passages
    ]
    return {"abstain": retrieval.abstain, "passages": passages}


class RetrievalFixtureTest(OfflineAsyncTestCase):
    """The indexing passes and the retrievals of the fixture."""

    async def test_fixture(self) -> None:
        """FR-LANG31: given conformance/fixtures/rag/retrieval.json, when its two indexing passes
        and five retrievals run on one memory vector port, then every report, write (fingerprints
        and vectors included) and retrieval equals the fixture's canonical text
        """
        fixture = json.loads(FIXTURE.read_text("utf-8"))
        setup = json.loads(fixture["setup"])
        embedder = hash_embedder(setup["dimensions"])
        chunking = ChunkOptions(
            size=setup["chunking"]["size"], overlap=setup["chunking"]["overlap"]
        )
        vectors = Recording(memory_vector_port())

        self.assertEqual(len(fixture["indexing"]), 2)
        for number, indexing in enumerate(fixture["indexing"]):
            with self.subTest(indexing=number):
                vectors.writes = []
                documents = [document_of(value) for value in json.loads(indexing["documents"])]
                report = await index_documents(
                    embedder=embedder, vectors=vectors, chunking=chunking, documents=documents
                )
                self.assertEqual(canonical(report_json(report)), indexing["report"])
                self.assertEqual(canonical(vectors.writes), indexing["writes"])

        self.assertEqual(len(fixture["queries"]), 5)
        for case in fixture["queries"]:
            with self.subTest(query=case["query"]):
                options = json.loads(case["retriever"])
                query = json.loads(case["query"])
                search = retriever(
                    embedder=embedder,
                    vectors=vectors,
                    mandatory_filter=options["mandatoryFilter"],
                    top_k=options["topK"],
                    min_similarity=options.get("minSimilarity"),
                    source_keys=options.get("sourceKeys", ()),
                )
                retrieval = await search.retrieve(query["text"], filter=query.get("filter", ()))
                self.assertEqual(canonical(retrieval_json(retrieval)), case["result"])
