# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/usage/keep-tenants-apart-and-forget-a-subject.test.ts
"""Keep tenants apart and forget a subject.

Task: keep each tenant's records apart with a view per request, record who deletes what, sweep old
records in the documented order, and forget every record of one subject.
"""

from lugos.core import (
    ConversationExchange,
    LugosError,
    RunRecord,
    SerializedRunState,
    run_state_from_json,
)
from lugos.governance import (
    ApprovalStoreView,
    AuditEntry,
    AuditOptions,
    ConversationStoreView,
    ForgetStores,
    Forgotten,
    RunStoreView,
    Scope,
    ScopedLifecycle,
    audited,
    forget,
    scoped,
)
from lugos.hitl import memory_approval_store, memory_run_store
from lugos.testing import OfflineAsyncTestCase, memory_conversation_store


def state(run_id: str) -> SerializedRunState:
    """Return the state of a run of the `support` agent."""
    return run_state_from_json(
        {
            "version": 1,
            "runId": run_id,
            "agent": "support",
            "messages": [
                {"role": "user", "content": [{"type": "text", "text": "Refund order 42"}]}
            ],
            "step": 1,
            "usage": {"inputTokens": 10, "outputTokens": 0},
            "pendingToolCalls": [],
            "toolResults": [],
            "approvals": [],
        }
    )


def ended(run_id: str) -> RunRecord:
    """Return an ended run record."""
    return RunRecord(run_id=run_id, state=state(run_id), status="ended", version=0, journal=())


class Clock:
    """The application's clock, set by the test."""

    def __init__(self) -> None:
        """Start at 1,000."""
        self.time = 1_000

    def now(self) -> int:
        """Return the time set."""
        return self.time


class KeepTenantsApartAndForgetASubjectTest(OfflineAsyncTestCase):
    """Keep tenants apart and forget a subject."""

    async def test_tenants(self) -> None:
        """given audited managed stores and a view per tenant and subject, when records are
        written, swept and forgotten, then each tenant sees only its own records, each deletion
        gives an entry, and forget removes the subject runs first
        """
        clock = Clock()
        entries: list[AuditEntry] = []
        # Build the audited stores per request too: `actor` is whoever deletes or prunes.
        audit = AuditOptions(sink=entries.append, clock=clock, actor="ops")
        run_store = audited(memory_run_store(clock), audit)
        approval_store = audited(memory_approval_store(clock), audit)
        conversation_store = audited(memory_conversation_store(clock), audit)

        # One view per request, where the tenant and the subject are known. A view is a store:
        # pass it to `create_approvals`, to `Conversation` or to a desk's `DurableRuns`.
        def views_for(
            tenant: str, subject: str
        ) -> tuple[RunStoreView, ApprovalStoreView, ConversationStoreView]:
            scope: Scope = {"tenant": tenant, "labels": {"subject": subject}}
            return (
                scoped(run_store, scope),
                scoped(approval_store, scope),
                scoped(conversation_store, scope),
            )

        acme_ada = views_for("acme", "ada")
        acme_bob = views_for("acme", "bob")
        globex_ada = views_for("globex", "ada")
        for index, (runs, approvals, conversations) in enumerate([acme_ada, acme_bob, globex_ada]):
            run_id = f"run-{index}"
            await runs.create(ended(run_id))
            await approvals.save_run(run_id, state(run_id))
            exchange = ConversationExchange(run_id=run_id, input="Hi", output="Hello")
            await conversations.append(f"thread-{index}", exchange)

        # The same id under another tenant is another record, and a view never reads across.
        self.assertIsNone(await acme_ada[0].load("run-2"))
        record = await globex_ada[0].load("run-2")
        self.assertEqual(None if record is None else record.status, "ended")

        # A retention sweep, from your own job: runs first, then their approvals, then the rest.
        clock.time = 5_000
        acme: ScopedLifecycle = scoped(run_store, {"tenant": "acme"})
        deleted = await acme.prune({"before": 2_000, "status": ["ended"], "limit": 1})
        for run_id in deleted:
            await approval_store.delete(run_id, scope={"tenant": "acme"})
        self.assertEqual(deleted, ["run-0"])
        self.assertEqual(
            [(entry["type"], entry.get("store"), entry.get("id")) for entry in entries],
            [("store.pruned", "run", None), ("store.deleted", "approval", "run-0")],
        )
        first = entries[0]
        self.assertEqual(
            [first.get(key) for key in ("actor", "tenant", "count", "before")],
            ["ops", "acme", 1, 2_000],
        )

        # Forget a subject in one tenant: empty labels are refused, never "every record".
        stores = ForgetStores(
            runs=run_store, approvals=approval_store, conversations=conversation_store
        )
        forgotten: Forgotten = await forget(
            stores, labels={"subject": "bob"}, scope={"tenant": "acme"}
        )
        self.assertEqual(
            (forgotten.runs, forgotten.approvals, forgotten.conversations),
            (["run-1"], ["run-1"], ["thread-1"]),
        )
        with self.assertRaises(LugosError) as empty:
            await forget(stores, labels={})
        self.assertEqual(empty.exception.code, "config_invalid")
        self.assertEqual(len(await globex_ada[2].load("thread-2", 5)), 1)

        # A sink that fails makes the deletion raise audit_failed, after it took effect.
        async def down(_entry: AuditEntry) -> None:
            raise OSError("log store down")

        strict = audited(memory_run_store(clock), AuditOptions(sink=down, clock=clock, actor="ops"))
        await strict.create(ended("r"))
        with self.assertRaises(LugosError) as refused:
            await strict.delete("r")
        self.assertEqual(refused.exception.code, "audit_failed")
        self.assertIsNone(await strict.load("r"))
