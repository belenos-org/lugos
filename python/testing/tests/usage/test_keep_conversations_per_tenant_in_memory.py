# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/keep-conversations-per-tenant-in-memory.test.ts
"""Task: keep conversations per tenant in memory, then list, prune and delete them.

As a retention job or an erasure request would. `memory_conversation_store` is a managed store:
each method takes an optional keyword `scope`, and it stamps each conversation with the time of
its last append, read from the clock it is given.
"""

from collections.abc import Sequence

from lugos.core import ConversationExchange, LugosConfigError
from lugos.testing import (
    LifecycleShape,
    ListQueryShape,
    ManagedConversationStoreShape,
    OfflineAsyncTestCase,
    PruneQueryShape,
    ScopeShape,
    SummaryShape,
    memory_conversation_store,
)


class Clock:
    """A clock the test moves."""

    def __init__(self, time: int) -> None:
        """Start at `time`."""
        self.time = time

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


class KeepConversationsPerTenantTest(OfflineAsyncTestCase):
    """keep conversations per tenant in memory"""

    async def test_two_tenants(self) -> None:
        """given a memory conversation store with a clock, when two tenants append, list, prune
        and delete, then each tenant sees only its own conversations, and the empty tenant is
        refused
        """
        clock = Clock(100)
        store: ManagedConversationStoreShape = memory_conversation_store(clock)

        acme: ScopeShape = {"tenant": "acme", "labels": {"subject": "u1"}}
        globex: ScopeShape = {"tenant": "globex"}
        await store.append(
            "support", ConversationExchange(run_id="run-1", input="Hi", output="Hello."), scope=acme
        )
        await store.append(
            "support", ConversationExchange(run_id="run-2", input="Yo", output="Hey."), scope=globex
        )
        clock.time = 300
        await store.append(
            "billing",
            ConversationExchange(run_id="run-3", input="Bill?", output="Sent."),
            scope=acme,
        )

        # The same conversation id under two tenants names two conversations.
        self.assertEqual(
            await store.load("support", 10, scope=globex),
            [ConversationExchange(run_id="run-2", input="Yo", output="Hey.")],
        )
        # Labels are written by the first append through a labelled scope; list filters on them.
        query: ListQueryShape = {"limit": 10, "labels": {"subject": "u1"}}
        page = await store.list(query, scope=acme)
        summaries: Sequence[SummaryShape] = page["items"]
        self.assertEqual(
            summaries,
            [
                {"id": "support", "updated_at": 100, "labels": {"subject": "u1"}},
                {"id": "billing", "updated_at": 300, "labels": {"subject": "u1"}},
            ],
        )
        self.assertNotIn("cursor", page)

        # A retention job prunes what was last written before its cut, tenant by tenant.
        cut: PruneQueryShape = {"before": 200, "limit": 100}
        self.assertEqual(await store.prune(cut, scope=acme), ["support"])
        self.assertEqual(len(await store.load("support", 10, scope=globex)), 1)

        # An erasure deletes by id: ok, then missing. A missing record is a value, not an error.
        lifecycle: LifecycleShape = store
        self.assertEqual(await lifecycle.delete("billing", scope=acme), "ok")
        self.assertEqual(await lifecycle.delete("billing", scope=acme), "missing")

        # The error met most: a tenant id that is the empty string, often an unset variable.
        with self.assertRaises(LugosConfigError):
            await store.list({"limit": 10}, scope={"tenant": ""})
