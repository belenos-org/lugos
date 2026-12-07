# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/acceptance/managed-stores.test.ts
"""FR-GOV2 to FR-GOV7 for runs and approvals (ADR 0017, section 5).

The managed memory run and approval stores pass the lifecycle contracts, the plain stores still
pass the existing contracts, and the approval store's JSON form carries tenants, labels and times
while a JSON form written before M14 still loads. With `opaque=True` the memory stores' state
and ask slots are `JsonValue`, and they pass the opaque-field contract (D-19, closed in M18).
"""

import json
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path

from lugos.core import (
    Clock,
    JsonValue,
    LugosConfigError,
    RunRecord,
    SerializedRunState,
    StoredRun,
    Usage,
    approval_record_from_json,
    run_state_from_json,
)
from lugos.hitl import MemoryApprovalStore, ScopeShape, memory_approval_store, memory_run_store
from lugos.testing import (
    ContractCase,
    OfflineAsyncTestCase,
    approval_store_contract,
    approval_store_lifecycle_contract,
    conversation_store_contract,
    memory_conversation_store,
    opaque_field_contract,
    run_store_contract,
    run_store_lifecycle_contract,
)

BADFABC = (
    Path(__file__).resolve().parents[4]
    / "typescript"
    / "packages"
    / "hitl"
    / "test"
    / "fixtures"
    / "approval-store-badfabc.json"
)


class At:
    """A clock that always reads one time."""

    def __init__(self, time: int) -> None:
        """Read `time`."""
        self.time = time

    def now(self) -> int:
        """Return the time."""
        return self.time


async def outcomes(cases: Sequence[ContractCase], prefix: str = "") -> tuple[int, list[str]]:
    """Return how many cases start with `prefix`, and the names of those among them that fail."""
    named = [case for case in cases if case.name.startswith(prefix)]
    failed: list[str] = []
    for case in named:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return len(named), failed


def lifecycle() -> list[list[ContractCase]]:
    """Return the run and approval lifecycle contracts over the managed memory stores."""
    return [
        run_store_lifecycle_contract(memory_run_store),
        approval_store_lifecycle_contract(memory_approval_store),
    ]


def run_state(run_id: str) -> SerializedRunState:
    """Return an empty state of `run_id` at step 1."""
    return SerializedRunState(
        run_id=run_id,
        agent="assistant",
        messages=(),
        step=1,
        usage=Usage(input_tokens=0, output_tokens=0),
        pending_tool_calls=(),
        tool_results=(),
        approvals=(),
    )


class ManagedStoresTest(OfflineAsyncTestCase):
    """the managed memory run and approval stores"""

    async def capability(self, prefix: str) -> None:
        """Every case of `prefix` passes for both stores."""
        for cases in lifecycle():
            count, failed = await outcomes(cases, prefix)
            self.assertGreater(count, 0)
            self.assertEqual(failed, [])

    async def test_delete(self) -> None:
        """FR-GOV2: given memoryRunStore and memoryApprovalStore with a clock, when delete is
        called on a unit, again, and on a leased running run, then the delete cases of their
        lifecycle contracts pass: ok then missing, nothing of the unit read by load, get, loadRun,
        forRun, pendingFor or list, the others unchanged, the holder's write lost and acquire
        missing
        """
        await self.capability("delete:")

    async def test_prune(self) -> None:
        """FR-GOV3: given the managed memory stores and a clock the cases move, when prune runs
        with before, status and limit, then the prune cases pass: ended runs by default and
        interrupted ones on request, never running ones; approval units with a stored run and no
        pending request answerable after the cut; at most limit per call; nothing the second time
        """
        await self.capability("prune:")

    async def test_opaque_fields(self) -> None:
        """FR-GOV6: given opaqueFieldContract and the memory run and approval stores with JsonValue
        slots, when the contract runs, then any JSON object or string in the state slot and an
        array in the ask slot read back deep-equal
        """
        cases = opaque_field_contract(
            runs=lambda: memory_run_store(At(0), opaque=True),
            approvals=lambda: memory_approval_store(At(0), opaque=True),
        )
        self.assertEqual(await outcomes(cases), (2, []))

    async def test_list(self) -> None:
        """FR-GOV4: given 25 records at distinct and equal times, 10 labelled subject u1, runs in
        all three statuses, when list is paged, filtered, written during a traversal and given
        invalid queries, then the list cases pass and the invalid queries reject with
        LugosConfigError
        """
        await self.capability("list")
        store = memory_run_store(At(0))
        with self.assertRaises(LugosConfigError):
            await store.list({"limit": 0})

    async def test_isolation(self) -> None:
        """FR-GOV5: given one managed memory store of each kind and the scopes A, B, none and the
        empty tenant, when the same ids are written under each, then the isolation cases pass and
        the empty tenant rejects with LugosConfigError
        """
        await self.capability("isolation:")
        approvals = memory_approval_store(At(0))
        with self.assertRaises(LugosConfigError):
            await approvals.for_run("r", scope={"tenant": ""})

    async def test_json_forms(self) -> None:
        """FR-GOV7: given the memory stores with and without a clock, a JSON form written at
        badfabc and a store holding two tenants, when the existing contracts run, the fixture
        loads and the two-tenant store goes through JSON, then every existing case passes, the
        fixture loads as unscoped records with no labels and updatedAt 0, and the reloaded store
        keeps each tenant apart
        """
        clock = At(7)
        for cases in [
            run_store_contract(memory_run_store),
            run_store_contract(lambda: memory_run_store(clock)),
            approval_store_contract(memory_approval_store),
            approval_store_contract(lambda: memory_approval_store(clock)),
            conversation_store_contract(memory_conversation_store),
            conversation_store_contract(lambda: memory_conversation_store(clock)),
        ]:
            self.assertEqual((await outcomes(cases))[1], [])

        old: JsonValue = json.loads(BADFABC.read_text(encoding="utf-8"))
        assert isinstance(old, dict)
        runs, records = old["runs"], old["records"]
        assert isinstance(runs, list) and isinstance(records, list)
        first_run, first_record = runs[0], records[0]
        assert isinstance(first_run, dict)
        loaded = MemoryApprovalStore.from_json(old, clock)
        self.assertEqual(
            await loaded.list({"limit": 10}),
            {"items": [{"id": "run-1", "updated_at": 0, "labels": {}}]},
        )
        self.assertEqual(
            sorted(record.request_id for record in await loaded.for_run("run-1")),
            ["req-1", "req-2"],
        )
        version, claimed = first_run["version"], first_run["claimed"]
        assert isinstance(version, int) and isinstance(claimed, bool)
        stored = StoredRun(
            state=run_state_from_json(first_run["state"]), version=version, claimed=claimed
        )
        self.assertEqual(await loaded.load_run("run-1"), stored)
        self.assertEqual(
            await MemoryApprovalStore.from_json(old).get("req-1"),
            approval_record_from_json(first_record),
        )

        store = memory_approval_store(clock)
        record = approval_record_from_json(first_record)
        for tenant in ["A", "B"]:
            await store.save_run(
                "run-1",
                replace(stored.state, agent=tenant),
                scope={"tenant": tenant, "labels": {"subject": tenant}},
            )
            await store.put(
                replace(record, request_id="req-1", input=tenant), scope={"tenant": tenant}
            )

        async def read(source: MemoryApprovalStore, tenant: str | None = None) -> list[object]:
            scope: ScopeShape | None = None if tenant is None else {"tenant": tenant}
            return [
                await source.load_run("run-1", scope=scope),
                await source.get("req-1", scope=scope),
                await source.list({"limit": 10}, scope=scope),
            ]

        reloaded = MemoryApprovalStore.from_json(json.loads(json.dumps(store.to_json())), clock)
        for tenant in ["A", "B", None]:
            self.assertEqual(await read(reloaded, tenant), await read(store, tenant))
        self.assertEqual(
            (await read(reloaded, "A"))[2],
            {"items": [{"id": "run-1", "updated_at": 7, "labels": {"subject": "A"}}]},
        )
        self.assertIsNone(await reloaded.get("req-1"))

    async def test_detached_prune(self) -> None:
        """given a managed memory approval store, when its prune is called detached from the
        store, then it deletes what it would as a method
        """
        store = memory_approval_store(At(100))
        await store.save_run("run-1", run_state("run-1"))
        prune = store.prune
        self.assertEqual(await prune({"before": 200}), ["run-1"])
        self.assertIsNone(await store.load_run("run-1"))

    async def test_extreme_times(self) -> None:
        """given managed memory stores whose clock gives negative times or times that String
        writes in exponent form, when every unit is listed one per page, then each page accepts
        the cursor the store issued and every unit is listed once
        """
        # A Python clock gives integers (divergence D-20): no fractional time, and an integer
        # never writes in exponent form; 10**21 is where the reference's String would.
        for time in [-5, 10**21, 0]:
            clock: Clock = At(time)
            runs = memory_run_store(clock)
            approvals = memory_approval_store(clock)
            for id in ["a", "b", "c"]:
                state = run_state(id)
                record = RunRecord(run_id=id, state=state, status="ended", version=0, journal=())
                await runs.create(record)
                await approvals.save_run(id, state)
            for store in [runs, approvals]:
                listed: list[str] = []
                cursor: str | None = None
                while True:
                    page = await store.list(
                        {"limit": 1} if cursor is None else {"limit": 1, "cursor": cursor}
                    )
                    listed.extend(item["id"] for item in page["items"])
                    cursor = page.get("cursor")
                    if cursor is None:
                        break
                self.assertEqual((time, listed), (time, ["a", "b", "c"]))
