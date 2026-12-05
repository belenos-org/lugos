# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/check-a-managed-store-with-the-lifecycle-contracts.test.ts
"""Task: check that the managed conversation store your application writes deletes, prunes, lists
and separates tenants as lugos expects, with conversation_store_lifecycle_contract.

The factory receives the clock each case moves: stamp each conversation's last write with it.
`run_store_lifecycle_contract` and `approval_store_lifecycle_contract` work the same way for run and
approval stores (`lugos.hitl` runs them against its memory stores).
"""

from collections.abc import Sequence
from typing import Literal

from lugos.core import Clock, ConversationExchange
from lugos.testing import (
    ContractCase,
    LifecycleShape,
    ListQueryShape,
    ManagedConversationStoreShape,
    OfflineAsyncTestCase,
    PageShape,
    PruneQueryShape,
    ScopeShape,
    SummaryShape,
    conversation_store_lifecycle_contract,
    memory_conversation_store,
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


class MemoryConversationStoreTest(OfflineAsyncTestCase):
    """given memoryConversationStore, when each lifecycle case is registered as a test, then each
    passes
    """

    async def run_case(self, name: str) -> None:
        """Run the case named `name` against the memory store."""
        cases = conversation_store_lifecycle_contract(memory_conversation_store)
        named = {case.name: case for case in cases}
        self.assertIn(name, named)
        await named[name].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        cases = conversation_store_lifecycle_contract(memory_conversation_store)
        self.assertEqual(len(cases), 11)
        for case in cases:
            with self.subTest(case.name):
                await case.run()

    async def test_delete(self) -> None:
        """delete: gives ok, then missing; no method reads or lists the deleted unit, and the
        others are unchanged
        """
        await self.run_case(
            "delete: gives ok, then missing; no method reads or lists the deleted unit, and the"
            " others are unchanged"
        )

    async def test_prune(self) -> None:
        """prune: deletes the units last written before `before` and returns their ids; a second
        identical prune deletes nothing
        """
        await self.run_case(
            "prune: deletes the units last written before `before` and returns their ids; a"
            " second identical prune deletes nothing"
        )

    async def test_prune_limit(self) -> None:
        """prune: `limit` bounds the units one prune deletes"""
        await self.run_case("prune: `limit` bounds the units one prune deletes")

    async def test_list_pages(self) -> None:
        """list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last
        page without a cursor, and each summary only id, updatedAt, labels and a run status
        """
        await self.run_case(
            "list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the"
            " last page without a cursor, and each summary only id, updatedAt, labels and a run"
            " status"
        )

    async def test_list_filters(self) -> None:
        """list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly
        the matching units
        """
        await self.run_case(
            "list: each filter (labels, updatedBefore, updatedAfter, a run status) returns"
            " exactly the matching units"
        )

    async def test_list_traversal(self) -> None:
        """list: a unit written during a traversal is returned at least once, and every other
        exactly once
        """
        await self.run_case(
            "list: a unit written during a traversal is returned at least once, and every other"
            " exactly once"
        )

    async def test_invalid_queries(self) -> None:
        """list and prune: an invalid limit, cursor or time rejects and changes nothing"""
        await self.run_case(
            "list and prune: an invalid limit, cursor or time rejects and changes nothing"
        )

    async def test_isolation_reads(self) -> None:
        """isolation: the same id under tenants A, B and none names three units, and every read
        under one tenant returns only its own
        """
        await self.run_case(
            "isolation: the same id under tenants A, B and none names three units, and every read"
            " under one tenant returns only its own"
        )

    async def test_isolation_lifecycle(self) -> None:
        """isolation: list, prune and delete under tenant A see and change only its units, and an
        unscoped list returns only the unscoped units
        """
        await self.run_case(
            "isolation: list, prune and delete under tenant A see and change only its units, and"
            " an unscoped list returns only the unscoped units"
        )

    async def test_empty_tenant(self) -> None:
        """isolation: the empty tenant rejects"""
        await self.run_case("isolation: the empty tenant rejects")

    async def test_append_after_delete(self) -> None:
        """delete: an append to a deleted conversation starts a conversation of one exchange"""
        await self.run_case(
            "delete: an append to a deleted conversation starts a conversation of one exchange"
        )


class Forgetful:
    """An application's store whose reads drop the scope: every tenant reads the unscoped table."""

    def __init__(self, clock: Clock) -> None:
        """Wrap a memory store."""
        self.inner = memory_conversation_store(clock)

    async def load(
        self, conversation_id: str, last: int, *, scope: ScopeShape | None = None
    ) -> Sequence[ConversationExchange]:
        """Load, forgetting the scope."""
        return await self.inner.load(conversation_id, last)

    async def append(
        self,
        conversation_id: str,
        exchange: ConversationExchange,
        *,
        scope: ScopeShape | None = None,
    ) -> None:
        """Append."""
        await self.inner.append(conversation_id, exchange, scope=scope)

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Delete."""
        return await self.inner.delete(id, scope=scope)

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Prune."""
        return await self.inner.prune(query, scope=scope)

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """List."""
        return await self.inner.list(query, scope=scope)


class CheckAManagedStoreTest(OfflineAsyncTestCase):
    """check a managed store with the lifecycle contracts"""

    async def test_forgetful_store(self) -> None:
        """given a store that forgets to pass the tenant to its table, when the contract runs,
        then the isolation cases fail and name the rule
        """
        failed = await failing(conversation_store_lifecycle_contract(Forgetful))
        self.assertIn(
            "isolation: the same id under tenants A, B and none names three units, and every read"
            " under one tenant returns only its own",
            failed,
        )
        self.assertTrue(all(name.startswith("isolation:") for name in failed))

        # The lifecycle methods every managed store adds, with their queries and summaries.
        lifecycle: LifecycleShape = memory_conversation_store()
        store: ManagedConversationStoreShape = memory_conversation_store()
        query: ListQueryShape = {"limit": 1}
        summaries: Sequence[SummaryShape] = (await lifecycle.list(query))["items"]
        self.assertEqual(summaries, [])
        self.assertEqual(await store.load("none", 1), [])
