# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts
"""Task: page through every document a memory_vector_port holds, to erase or re-index them (ADR
0020, section 7).

`list_documents(limit, cursor)` answers at most `limit` documents with their fingerprints, in
ascending order of document id by Unicode code point, and a cursor while documents remain.
"""

import json
from collections.abc import Sequence

from lugos.core import LugosConfigError, VectorRecord
from lugos.testing import (
    DocumentPageShape,
    ListableVectorPortShape,
    ListedDocumentShape,
    OfflineAsyncTestCase,
    memory_vector_port,
)


async def holding(document_ids: Sequence[str]) -> ListableVectorPortShape:
    """Return a memory port holding one chunk for each id, stored with the fingerprint `<id>-v1`."""
    port = memory_vector_port()
    for document_id in document_ids:
        chunk = VectorRecord(
            id=f"{document_id}#0",
            document_id=document_id,
            content=document_id,
            metadata={},
            vector=(1.0,),
        )
        await port.replace_document(document_id, f"{document_id}-v1", [chunk])
    return port


# U+FF5A comes before U+1F600 by code point, although its UTF-16 unit is the greater one.
WIDE_Z = chr(0xFF5A)
GRINNING = chr(0x1F600)


def listed(*document_ids: str) -> list[ListedDocumentShape]:
    """Return the listed documents of `document_ids`, each with the fingerprint `<id>-v1`."""
    return [
        {"document_id": document_id, "fingerprint": f"{document_id}-v1"}
        for document_id in document_ids
    ]


class ListTheDocumentsOfAMemoryVectorPortTest(OfflineAsyncTestCase):
    """List the documents of a memory vector port."""

    async def test_pages(self) -> None:
        """FR-FU11: given memoryVectorPort holding five documents, when listDocuments pages with
        limit 2 to the end, then each document id appears exactly once with its fingerprint, in
        ascending code-point order, and the last page has no cursor
        """
        port = await holding(["b", WIDE_Z, GRINNING, "a", "B"])

        first = await port.list_documents(2)
        self.assertEqual(list(first["items"]), listed("B", "a"))
        self.assertIsInstance(first.get("cursor"), str)
        second = await port.list_documents(2, first.get("cursor"))
        self.assertEqual(list(second["items"]), listed("b", WIDE_Z))
        self.assertIsInstance(second.get("cursor"), str)
        last: DocumentPageShape = await port.list_documents(2, second.get("cursor"))
        self.assertEqual(last, {"items": listed(GRINNING)})

    async def test_deleted_between_pages(self) -> None:
        """FR-FU11: given memoryVectorPort holding five documents, when a document is deleted
        between two pages, then it is not listed and the paging does not fail
        """
        port = await holding(["a", "b", "c", "d", "e"])
        first = await port.list_documents(2)
        self.assertEqual(list(first["items"]), listed("a", "b"))
        # The last document listed, which the cursor names, and one not listed yet.
        await port.delete_document("b")
        await port.delete_document("d")
        self.assertEqual(
            await port.list_documents(2, first.get("cursor")), {"items": listed("c", "e")}
        )

    async def test_invalid_limit(self) -> None:
        """FR-FU11: given memoryVectorPort holding five documents, when limit is 0, 1,001 or not
        an integer, then each is refused with config_invalid before any read
        """
        port = await holding(["a", "b", "c", "d", "e"])
        for limit in (0, 1_001, json.loads("1.5")):
            with self.subTest(limit=limit):
                with self.assertRaises(LugosConfigError) as raised:
                    await port.list_documents(limit)
                self.assertEqual(raised.exception.code, "config_invalid")
        self.assertEqual(len((await port.list_documents(1_000))["items"]), 5)
