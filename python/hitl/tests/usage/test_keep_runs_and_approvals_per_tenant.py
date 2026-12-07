# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/keep-runs-and-approvals-per-tenant.test.ts
"""Task: keep the runs and approvals of several tenants in one process, and delete, prune or list.

Pass a clock to `memory_run_store` or `memory_approval_store` to stamp each write: the same store
port, plus `delete`, `prune` and `list`, and an optional keyword `scope` `{ tenant, labels }` on
every method. Your durable store runs the same lifecycle contracts from `lugos.testing` as the
memory stores do below. With `opaque=True` the state and ask slots hold any JSON, such as sealed
values: type such a store as `ManagedRunStoreOf[JsonValue]` and check it with the opaque-field
contract.
"""

import json
from collections.abc import Sequence

from lugos.core import JsonValue, SerializedRunState, TextPart, Usage, UserMessage
from lugos.hitl import (
    LabelsShape,
    LifecycleShape,
    ListQueryShape,
    ManagedApprovalStoreOf,
    ManagedApprovalStoreShape,
    ManagedRunStoreOf,
    ManagedRunStoreShape,
    MemoryApprovalStore,
    PageShape,
    PruneQueryShape,
    ScopeShape,
    SummaryShape,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import (
    ContractCase,
    OfflineAsyncTestCase,
    approval_store_lifecycle_contract,
    opaque_field_contract,
    run_store_lifecycle_contract,
)
from lugos.testing import ManagedApprovalStoreShape as ContractApprovalShape
from lugos.testing import ManagedRunStoreShape as ContractRunShape


def RUNS() -> list[ContractCase]:  # noqa: N802
    """Return the run store lifecycle cases over the managed memory run store."""
    return run_store_lifecycle_contract(memory_run_store)


def APPROVALS() -> list[ContractCase]:  # noqa: N802
    """Return the approval store lifecycle cases over the managed memory approval store."""
    return approval_store_lifecycle_contract(memory_approval_store)


def opaque_runs() -> ManagedRunStoreOf[JsonValue]:
    """Return a memory run store whose state slot holds any JSON."""
    return memory_run_store(opaque=True)


def opaque_approvals() -> ManagedApprovalStoreOf[JsonValue, JsonValue]:
    """Return a memory approval store whose state and ask slots hold any JSON."""
    return memory_approval_store(opaque=True)


def OPAQUE() -> list[ContractCase]:  # noqa: N802
    """Return the opaque-field cases over the memory stores with `JsonValue` slots."""
    return opaque_field_contract(runs=opaque_runs, approvals=opaque_approvals)


class ManagedMemoryStoresTest(OfflineAsyncTestCase):
    """given the managed memory stores, when each lifecycle case is registered as a test, then
    each passes
    """

    async def passes(self, cases: Sequence[ContractCase], name: str) -> None:
        """Run the case named `name`."""
        named = {case.name: case for case in cases}
        self.assertIn(name, named)
        await named[name].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        cases = [*RUNS(), *APPROVALS(), *OPAQUE()]
        self.assertEqual(len(cases), 25)
        for case in cases:
            with self.subTest(case.name):
                await case.run()

    async def test_opaque_runs(self) -> None:
        """opaque fields: a run store keeps any JSON in its state slot, through create, write and
        load
        """
        await self.passes(
            OPAQUE(),
            "opaque fields: a run store keeps any JSON in its state slot, through create, write"
            " and load",
        )

    async def test_opaque_approvals(self) -> None:
        """opaque fields: an approval store keeps any JSON in its state and ask slots, through
        saveRun, loadRun, claimRun, put, get and answer
        """
        await self.passes(
            OPAQUE(),
            "opaque fields: an approval store keeps any JSON in its state and ask slots, through"
            " saveRun, loadRun, claimRun, put, get and answer",
        )

    async def test_run_delete(self) -> None:
        """delete: gives ok, then missing; no method reads or lists the deleted unit, and the others
        are unchanged
        """
        await self.passes(
            RUNS(),
            "delete: gives ok, then missing; no method reads or lists the deleted unit, and the "
            "others are unchanged",
        )

    async def test_run_prune(self) -> None:
        """prune: deletes the units last written before `before` and returns their ids; a second
        identical prune deletes nothing
        """
        await self.passes(
            RUNS(),
            "prune: deletes the units last written before `before` and returns their ids; a second"
            " identical prune deletes nothing",
        )

    async def test_run_prune_limit(self) -> None:
        """prune: `limit` bounds the units one prune deletes"""
        await self.passes(RUNS(), "prune: `limit` bounds the units one prune deletes")

    async def test_run_list_pages(self) -> None:
        """list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last
        page without a cursor, and each summary only id, updatedAt, labels and a run status
        """
        await self.passes(
            RUNS(),
            "list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the "
            "last page without a cursor, and each summary only id, updatedAt, labels and a run "
            "status",
        )

    async def test_run_list_filters(self) -> None:
        """list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the
        matching units
        """
        await self.passes(
            RUNS(),
            "list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly"
            " the matching units",
        )

    async def test_run_list_traversal(self) -> None:
        """list: a unit written during a traversal is returned at least once, and every other
        exactly once
        """
        await self.passes(
            RUNS(),
            "list: a unit written during a traversal is returned at least once, and every other "
            "exactly once",
        )

    async def test_run_invalid(self) -> None:
        """list and prune: an invalid limit, cursor or time rejects and changes nothing"""
        await self.passes(
            RUNS(), "list and prune: an invalid limit, cursor or time rejects and changes nothing"
        )

    async def test_run_isolation_reads(self) -> None:
        """isolation: the same id under tenants A, B and none names three units, and every read
        under one tenant returns only its own
        """
        await self.passes(
            RUNS(),
            "isolation: the same id under tenants A, B and none names three units, and every read "
            "under one tenant returns only its own",
        )

    async def test_run_isolation_lifecycle(self) -> None:
        """isolation: list, prune and delete under tenant A see and change only its units, and an
        unscoped list returns only the unscoped units
        """
        await self.passes(
            RUNS(),
            "isolation: list, prune and delete under tenant A see and change only its units, and "
            "an unscoped list returns only the unscoped units",
        )

    async def test_run_empty_tenant(self) -> None:
        """isolation: the empty tenant rejects"""
        await self.passes(RUNS(), "isolation: the empty tenant rejects")

    async def test_run_delete_leased(self) -> None:
        """delete: a run deleted under a live lease gives ok; its holder's write then gives lost,
        and acquire gives missing
        """
        await self.passes(
            RUNS(),
            "delete: a run deleted under a live lease gives ok; its holder's write then gives "
            "lost, and acquire gives missing",
        )

    async def test_run_prune_status(self) -> None:
        """prune: deletes only records whose status is in `status` (default ended), never a running
        one
        """
        await self.passes(
            RUNS(),
            "prune: deletes only records whose status is in `status` (default ended), never a "
            "running one",
        )

    async def test_approval_delete(self) -> None:
        """delete: gives ok, then missing; no method reads or lists the deleted unit, and the others
        are unchanged
        """
        await self.passes(
            APPROVALS(),
            "delete: gives ok, then missing; no method reads or lists the deleted unit, and the "
            "others are unchanged",
        )

    async def test_approval_prune(self) -> None:
        """prune: deletes the units last written before `before` and returns their ids; a second
        identical prune deletes nothing
        """
        await self.passes(
            APPROVALS(),
            "prune: deletes the units last written before `before` and returns their ids; a second"
            " identical prune deletes nothing",
        )

    async def test_approval_prune_limit(self) -> None:
        """prune: `limit` bounds the units one prune deletes"""
        await self.passes(APPROVALS(), "prune: `limit` bounds the units one prune deletes")

    async def test_approval_list_pages(self) -> None:
        """list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last
        page without a cursor, and each summary only id, updatedAt, labels and a run status
        """
        await self.passes(
            APPROVALS(),
            "list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the "
            "last page without a cursor, and each summary only id, updatedAt, labels and a run "
            "status",
        )

    async def test_approval_list_filters(self) -> None:
        """list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the
        matching units
        """
        await self.passes(
            APPROVALS(),
            "list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly"
            " the matching units",
        )

    async def test_approval_list_traversal(self) -> None:
        """list: a unit written during a traversal is returned at least once, and every other
        exactly once
        """
        await self.passes(
            APPROVALS(),
            "list: a unit written during a traversal is returned at least once, and every other "
            "exactly once",
        )

    async def test_approval_invalid(self) -> None:
        """list and prune: an invalid limit, cursor or time rejects and changes nothing"""
        await self.passes(
            APPROVALS(),
            "list and prune: an invalid limit, cursor or time rejects and changes nothing",
        )

    async def test_approval_isolation_reads(self) -> None:
        """isolation: the same id under tenants A, B and none names three units, and every read
        under one tenant returns only its own
        """
        await self.passes(
            APPROVALS(),
            "isolation: the same id under tenants A, B and none names three units, and every read "
            "under one tenant returns only its own",
        )

    async def test_approval_isolation_lifecycle(self) -> None:
        """isolation: list, prune and delete under tenant A see and change only its units, and an
        unscoped list returns only the unscoped units
        """
        await self.passes(
            APPROVALS(),
            "isolation: list, prune and delete under tenant A see and change only its units, and "
            "an unscoped list returns only the unscoped units",
        )

    async def test_approval_empty_tenant(self) -> None:
        """isolation: the empty tenant rejects"""
        await self.passes(APPROVALS(), "isolation: the empty tenant rejects")

    async def test_approval_prune_answerable(self) -> None:
        """prune: a unit goes only when it holds a stored run and no pending request still
        answerable at `before`
        """
        await self.passes(
            APPROVALS(),
            "prune: a unit goes only when it holds a stored run and no pending request still "
            "answerable at `before`",
        )


class Clock:
    """A clock the test moves."""

    def __init__(self, time: int) -> None:
        """Start at `time`."""
        self.time = time

    def now(self) -> int:
        """Return the time the test set."""
        return self.time


class KeepRunsAndApprovalsPerTenantTest(OfflineAsyncTestCase):
    """keep runs and approvals per tenant"""

    async def test_two_tenants(self) -> None:
        """given two tenants saving the same run id, when one deletes it and the other lists, then
        only the deleter lost it and the labels survive a restart
        """
        clock = Clock(1000)
        store = memory_approval_store(clock)
        acme: ScopeShape = {"tenant": "acme", "labels": {"team": "support"}}
        globex: ScopeShape = {"tenant": "globex"}
        # A run state as the desk saves it; any serialized state works the same.
        state = SerializedRunState(
            run_id="run-1",
            agent="support",
            messages=(UserMessage(content=(TextPart(text="Refund order 42"),)),),
            step=1,
            usage=Usage(input_tokens=1, output_tokens=0),
            pending_tool_calls=(),
            tool_results=(),
            approvals=(),
        )
        await store.save_run("run-1", state, scope=acme)
        clock.time = 2000
        await store.save_run("run-1", state, scope=globex)

        self.assertEqual(await store.delete("run-1", scope=acme), "ok")
        self.assertIsNone(await store.load_run("run-1", scope=acme))
        query: ListQueryShape = {"limit": 10}
        page: PageShape = await store.list(query, scope=globex)
        self.assertEqual(
            [(item["id"], item["updated_at"]) for item in page["items"]], [("run-1", 2000)]
        )

        # The JSON form keeps each unit's tenant, labels and last write; from_json with a clock
        # restores the managed store.
        clock.time = 3000
        await store.save_run("run-2", state, scope=acme)
        restored = MemoryApprovalStore.from_json(json.loads(json.dumps(store.to_json())), clock)
        labels: LabelsShape = {"team": "support"}
        summaries: Sequence[SummaryShape] = (
            await restored.list({"limit": 10, "labels": labels}, scope=acme)
        )["items"]
        self.assertEqual([item["id"] for item in summaries], ["run-2"])
        prune: PruneQueryShape = {"before": 2500}
        self.assertEqual(await restored.prune(prune, scope=globex), ["run-1"])

        # The runs side: a managed run store keeps a record per tenant, with the same lifecycle.
        runs = memory_run_store(clock)
        lifecycle: LifecycleShape = runs
        run_shape: ManagedRunStoreShape = runs
        approval_shape: ManagedApprovalStoreShape = store
        # The hitl shapes and the contracts' shapes describe the same stores.
        contract_runs: ContractRunShape = run_shape
        contract_approvals: ContractApprovalShape = approval_shape
        self.assertEqual(await lifecycle.list(query), {"items": []})
        self.assertIsNone(await contract_runs.load("run-1"))
        self.assertEqual(await contract_approvals.for_run("run-1"), [])
