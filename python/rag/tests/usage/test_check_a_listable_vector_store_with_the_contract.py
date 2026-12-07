# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts
"""Task: give a vector store adapter `list_documents`, so that an application can find every
document to erase or re-index, and check it with listable_vector_port_contract (ADR 0020,
section 7).

The adapter here wraps memory_vector_port as a store adapter wraps its client.
"""

from collections.abc import Sequence

from lugos.core import Filter, VectorHit, VectorRecord
from lugos.rag import DocumentPage, ListableVectorPort, ListedDocument
from lugos.testing import (
    ContractCase,
    ListableVectorPortShape,
    OfflineAsyncTestCase,
    listable_vector_port_contract,
    memory_vector_port,
)


class ListableStore:
    """A vector store adapter that implements ListableVectorPort."""

    def __init__(self) -> None:
        """Connect to a fresh store."""
        self.store = memory_vector_port()

    async def replace_document(
        self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]
    ) -> None:
        """Replace the document's chunks."""
        await self.store.replace_document(document_id, fingerprint, chunks)

    async def fingerprint(self, document_id: str) -> str | None:
        """Return the document's fingerprint."""
        return await self.store.fingerprint(document_id)

    async def delete_document(self, document_id: str) -> None:
        """Delete the document."""
        await self.store.delete_document(document_id)

    async def query(
        self, vector: Sequence[float], top_k: int, filter: Filter
    ) -> Sequence[VectorHit]:
        """Query the store."""
        return await self.store.query(vector, top_k, filter)

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPage:
        """List one page of documents."""
        page = await self.store.list_documents(limit, cursor)
        items: list[ListedDocument] = [
            {"document_id": item["document_id"], "fingerprint": item["fingerprint"]}
            for item in page["items"]
        ]
        return {"items": items, "cursor": page["cursor"]} if "cursor" in page else {"items": items}


def as_shape(port: ListableVectorPort) -> ListableVectorPortShape:
    """Return `port` as the shape of lugos.testing: the two declarations are the same."""
    return port


def as_port(port: ListableVectorPortShape) -> ListableVectorPort:
    """Return the shape of lugos.testing as a `ListableVectorPort`."""
    return port


def listable_store() -> ListableVectorPort:
    """Return a fresh adapter."""
    return ListableStore()


class CheckAListableVectorStoreWithTheContractTest(OfflineAsyncTestCase):
    """Check a listable vector store with the contract."""

    async def test_contract(self) -> None:
        """FR-FU12: given an adapter that implements ListableVectorPort, when
        listableVectorPortContract runs against it, then it passes every case, and an application
        pages through it to erase every document
        """
        cases: list[ContractCase] = listable_vector_port_contract(
            lambda: as_shape(as_port(as_shape(listable_store())))
        )
        self.assertEqual(len(cases), 4)
        for case in cases:
            with self.subTest(case.name):
                await case.run()

        vectors = listable_store()
        for document_id in ("guide", "faq", "terms"):
            await vectors.replace_document(document_id, f"{document_id}-v1", [])
        # Erase page by page: a document deleted after its page is listed does not fail the paging.
        cursor: str | None = None
        while True:
            page = await vectors.list_documents(2, cursor)
            for item in page["items"]:
                await vectors.delete_document(item["document_id"])
            cursor = page.get("cursor")
            if cursor is None:
                break
        self.assertEqual(await vectors.list_documents(10), {"items": []})
