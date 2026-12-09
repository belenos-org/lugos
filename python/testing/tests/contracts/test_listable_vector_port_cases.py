# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/contracts/listable-vector-port-cases.test.ts
"""The listable vector port contract (ADR 0020, section 7): memory_vector_port passes every case,
and each planted port fails the case named for its fault.

lugos.rag runs the same contract through an adapter that implements its ListableVectorPort.
"""

from collections.abc import Sequence

from lugos.core import Filter, VectorHit, VectorRecord
from lugos.testing import (
    ContractCase,
    DocumentPageShape,
    ListableVectorPortShape,
    OfflineAsyncTestCase,
    listable_vector_port_contract,
    memory_vector_port,
)


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Return the names of the cases that raise."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class Planted:
    """A memory port whose `list_documents` each planted port below replaces."""

    def __init__(self) -> None:
        """Wrap a fresh memory port."""
        self.inner: ListableVectorPortShape = memory_vector_port()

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

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
        """Delegate."""
        return await self.inner.list_documents(limit, cursor)


class Repeating(Planted):
    """The cursor names the last document but one, so each page starts with a listed one."""

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
        """List, then move the cursor back by one document."""
        page = await self.inner.list_documents(limit, cursor)
        items = page["items"]
        if "cursor" in page and len(items) >= 2:
            return {"items": items, "cursor": items[-2]["document_id"]}
        return page


class Dropping(Planted):
    """Each page after the first loses its first document."""

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
        """List, then drop the first document of a page after the first."""
        page = await self.inner.list_documents(limit, cursor)
        if cursor is None:
            return page
        dropped: DocumentPageShape = {"items": page["items"][1:]}
        if "cursor" in page:
            dropped["cursor"] = page["cursor"]
        return dropped


class Unbounded(Planted):
    """Ignores `limit`."""

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
        """List with the largest limit."""
        return await self.inner.list_documents(1_000, cursor)


class WrongFingerprint(Planted):
    """Lists every document with the fingerprint `v1`."""

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
        """List, then replace each fingerprint."""
        page = await self.inner.list_documents(limit, cursor)
        wrong: DocumentPageShape = {
            "items": [
                {"document_id": item["document_id"], "fingerprint": "v1"} for item in page["items"]
            ]
        }
        if "cursor" in page:
            wrong["cursor"] = page["cursor"]
        return wrong


class ListableVectorPortCasesTest(OfflineAsyncTestCase):
    """The listable vector port contract."""

    async def test_planted_ports(self) -> None:
        """FR-FU12: given listableVectorPortContract and planted ports that repeat an id across
        pages, drop a document, ignore limit or list a wrong fingerprint, when the contract runs
        against each and against memoryVectorPort, then the memory port passes every case and each
        planted port fails the case named for its fault
        """
        cases = listable_vector_port_contract(memory_vector_port)
        self.assertEqual(len(cases), 6)
        self.assertEqual(await failing(cases), [])

        faults: list[tuple[str, type[Planted]]] = [
            ("listDocuments: no document is listed twice across the pages", Repeating),
            (
                "listDocuments: every document present for the whole paging is listed, and one"
                " deleted before its page is not",
                Dropping,
            ),
            (
                "listDocuments: a page holds at most limit documents, and only the last page has"
                " no cursor",
                Unbounded,
            ),
            (
                "listDocuments: each document is listed with the fingerprint it was last stored"
                " with",
                WrongFingerprint,
            ),
        ]
        for name, port in faults:
            with self.subTest(name):
                self.assertIn(name, [case.name for case in cases])
                self.assertIn(name, await failing(listable_vector_port_contract(port)))
