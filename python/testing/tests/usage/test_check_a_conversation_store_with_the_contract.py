# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/check-a-conversation-store-with-the-contract.test.ts
"""Task: check the conversation store your application writes with conversation_store_contract.

`make_store()` returns a fresh, empty store. The reference runs the contract on its
`memoryConversationStore`, which comes with the second wave; here the store written in the tests
(`MemoryConversationStore`, ADR 0018, section 5) stands in for it, and each broken store below
fails at least one case, named after the rule it broke.
"""

from collections.abc import Sequence

from lugos.core import ConversationExchange
from lugos.testing import ContractCase, OfflineAsyncTestCase, conversation_store_contract

from ..support.stores import MemoryConversationStore


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Run every case and return the names of those that raised."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class AppendingDuplicates:
    """A store an application could write: one list per id. It forgets the retried-commit rule."""

    def __init__(self) -> None:
        """Start empty."""
        self.conversations: dict[str, list[ConversationExchange]] = {}

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges."""
        return self.conversations.get(conversation_id, [])[-last:]

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append, even a run already held."""
        self.conversations.setdefault(conversation_id, []).append(exchange)


class IgnoringLast(MemoryConversationStore):
    """The bug: `load` returns every exchange."""

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return every exchange."""
        return await super().load(conversation_id, 2**53)


class Reversed(MemoryConversationStore):
    """The bug: `load` returns the newest exchange first."""

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the exchanges newest first."""
        return list(reversed(await super().load(conversation_id, last)))


class Mixing:
    """The bug: one list for every id."""

    def __init__(self) -> None:
        """Start empty."""
        self.exchanges: list[ConversationExchange] = []

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges of every conversation."""
        return self.exchanges[-last:] if last > 0 else []

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append to the one list."""
        self.exchanges.append(exchange)


class MemoryConversationStoreTest(OfflineAsyncTestCase):
    """given memoryConversationStore, when each contract case is registered as a test, then each
    passes
    """

    async def run_case(self, name: str) -> None:
        """Run the case named `name` against the memory store."""
        cases = {case.name: case for case in conversation_store_contract(MemoryConversationStore)}
        await cases[name].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        for case in conversation_store_contract(MemoryConversationStore):
            with self.subTest(case.name):
                await case.run()

    async def test_whole(self) -> None:
        """load: returns the exchanges whole, in append order"""
        await self.run_case("load: returns the exchanges whole, in append order")

    async def test_last(self) -> None:
        """load: returns the last `last` exchanges, in append order"""
        await self.run_case("load: returns the last `last` exchanges, in append order")

    async def test_isolated(self) -> None:
        """load: ids are isolated: each id returns only the exchanges appended to it"""
        await self.run_case(
            "load: ids are isolated: each id returns only the exchanges appended to it"
        )

    async def test_unknown(self) -> None:
        """load: an unknown id returns [], in an empty store and beside other conversations"""
        await self.run_case(
            "load: an unknown id returns [], in an empty store and beside other conversations"
        )

    async def test_duplicate(self) -> None:
        """append: an exchange with the same runId as a stored one stores nothing, and the first
        is kept
        """
        await self.run_case(
            "append: an exchange with the same runId as a stored one stores nothing, and the"
            " first is kept"
        )


class CheckAConversationStoreTest(OfflineAsyncTestCase):
    """Check a conversation store with the contract."""

    async def test_planted_stores(self) -> None:
        """FR-CV5: given conversationStoreContract, when it runs against
        memoryConversationStore, and against planted stores that ignore `last`, return exchanges
        out of order, or mix two ids, then the memory store passes: append order kept, the last
        `last` exchanges returned, ids isolated, `[]` for an unknown id. Each planted store fails
        at least one case
        """
        cases = conversation_store_contract(MemoryConversationStore)
        fragments = ["append order", "last `last` exchanges", "ids are isolated", "unknown id"]
        for case, fragment in zip(cases, [*fragments, "same runId"], strict=True):
            self.assertIn(fragment, case.name)
        self.assertEqual(await failing(cases), [])

        ignoring_last = await failing(conversation_store_contract(IgnoringLast))
        self.assertEqual(len(ignoring_last), 1)
        self.assertTrue(ignoring_last[0].startswith("load: returns the last `last` exchanges"))
        self.assertGreater(len(await failing(conversation_store_contract(Reversed))), 0)
        self.assertGreater(len(await failing(conversation_store_contract(Mixing))), 0)

    async def test_duplicate_run(self) -> None:
        """FR-IK7: given conversationStoreContract, when it runs against
        `memoryConversationStore`, and against a planted store that stores a second exchange with
        the same `runId`, then the memory store passes, keeping one exchange per `runId` and the
        first one's content; the planted store fails the duplicate case
        """
        store = MemoryConversationStore()
        await store.append(
            "conv-1", ConversationExchange(run_id="run-1", input="first", output="kept")
        )
        scored = ConversationExchange(run_id="run-2", input="Score?", output={"score": 3})
        await store.append("conv-1", scored)
        await store.append(
            "conv-2", ConversationExchange(run_id="run-3", input="Yo", output="Hey.")
        )
        # A commit retried after a crash appends run-1 again, behind run-2: the first is kept.
        await store.append(
            "conv-1", ConversationExchange(run_id="run-1", input="retry", output="dropped")
        )
        self.assertEqual(
            await store.load("conv-1", 10),
            [ConversationExchange(run_id="run-1", input="first", output="kept"), scored],
        )
        self.assertEqual(await store.load("conv-1", 1), [scored])
        self.assertEqual(
            await store.load("conv-2", 10),
            [ConversationExchange(run_id="run-3", input="Yo", output="Hey.")],
        )
        self.assertEqual(await store.load("conv-3", 10), [])

        # The error a store author meets most: a commit retried after a crash stores twice.
        self.assertEqual(
            await failing(conversation_store_contract(AppendingDuplicates)),
            [
                "append: an exchange with the same runId as a stored one stores nothing, and the"
                " first is kept"
            ],
        )
