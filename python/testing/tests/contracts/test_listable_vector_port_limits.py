# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/contracts/listable-vector-port-cases.test.ts
"""The listable vector port contract on short pages, other limits and invalid limits.

They port the three tests that listable-vector-port-cases.test.ts gained in `lugos-jn3`
(ADR 0020 §7); `test_listable_vector_port_cases.py` ports the others.
"""

from lugos.testing import (
    DocumentPageShape,
    OfflineAsyncTestCase,
    listable_vector_port_contract,
    memory_vector_port,
)

from .test_listable_vector_port_cases import Planted, failing


class ShortPages(Planted):
    """Pages of one document, then an empty last page without a cursor."""

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
        """Check the limit, then list one document, always with a cursor."""
        await self.inner.list_documents(limit, cursor)
        items = (await self.inner.list_documents(1, cursor))["items"]
        return {"items": items, "cursor": items[-1]["document_id"]} if items else {"items": []}


class ByTwo(Planted):
    """Pages by two documents whatever the limit."""

    async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
        """Check the limit, then list two documents."""
        await self.inner.list_documents(limit, cursor)
        return await self.inner.list_documents(2, cursor)


def accepting(bad: object) -> type[Planted]:
    """Return a port that accepts the limit `bad` and lists two documents for it."""

    class Accepting(Planted):
        async def list_documents(self, limit: int, cursor: str | None = None) -> DocumentPageShape:
            return await self.inner.list_documents(2 if limit == bad else limit, cursor)

    return Accepting


class ListableVectorWindowTest(OfflineAsyncTestCase):
    """The listable vector port contract on short pages, other limits and invalid limits."""

    async def test_short_pages(self) -> None:
        """given a port that answers pages of one document and then an empty last page without
        a cursor, when listableVectorPortContract runs against it, then it passes every case
        """
        self.assertEqual(await failing(listable_vector_port_contract(ShortPages)), [])

    async def test_pages_by_two(self) -> None:
        """given a port that pages by two documents whatever the limit, when
        listableVectorPortContract runs against it, then it fails the case that pages with limits
        1 and 3
        """
        name = (
            "listDocuments: with limits 1 and 3 too, a page holds at most limit documents, only"
            " the last page has no cursor, and every document is listed once"
        )
        cases = listable_vector_port_contract(memory_vector_port)
        self.assertIn(name, [case.name for case in cases])
        self.assertEqual(await failing(listable_vector_port_contract(ByTwo)), [name])

    async def test_invalid_limits(self) -> None:
        """given ports that accept a limit of 0, 1,001 or 1.5, when listableVectorPortContract
        runs against each, then each fails the case that refuses invalid limits
        """
        name = (
            "listDocuments: a limit of 0, 1,001 or 1.5 rejects with a LugosError coded"
            " config_invalid before any read"
        )
        cases = listable_vector_port_contract(memory_vector_port)
        self.assertIn(name, [case.name for case in cases])
        for bad in (0, 1_001, 1.5):
            with self.subTest(bad):
                failed = await failing(listable_vector_port_contract(accepting(bad)))
                self.assertEqual(failed, [name])
