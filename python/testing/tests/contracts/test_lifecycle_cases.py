# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/contracts/lifecycle-cases.test.ts
"""The lifecycle contracts (ADR 0017, sections 3 to 5).

The managed `memory_conversation_store` and reference managed run and approval stores pass every
case, and a planted store fails the cases of the rule it breaks. `lugos.hitl` runs the same
contracts against its memory run and approval stores. The opaque-field contract runs on stores
whose slots are `JsonValue` (D-19, closed in M18).

FR-PRT10: the store shapes are generic over their slots, and `opaque_field_contract` passes on
stores holding envelope objects and envelope text (`test_opaque_fields`).
"""

from collections.abc import Callable, Sequence
from dataclasses import replace
from typing import Literal

from lugos.core import ApprovalRecord, ApprovalWrite, Clock, ConversationExchange, JsonValue
from lugos.testing import (
    ContractCase,
    ListQueryShape,
    ManagedApprovalStoreShape,
    MemoryConversationStore,
    OfflineAsyncTestCase,
    PageShape,
    PruneQueryShape,
    RunRecordOf,
    RunWriteOf,
    ScopeShape,
    approval_store_lifecycle_contract,
    conversation_store_lifecycle_contract,
    memory_conversation_store,
    opaque_field_contract,
    run_store_lifecycle_contract,
)

from ..support.managed_stores import (
    OpaqueApprovals,
    ReferenceManagedApprovalStore,
    ReferenceManagedRunStore,
    ReferenceManagedRunStoreOf,
    opaque_runs,
)


async def outcomes(cases: Sequence[ContractCase], prefix: str) -> tuple[list[str], list[str]]:
    """Return the names of the cases that start with `prefix`, and those among them that fail."""
    named = [case for case in cases if case.name.startswith(prefix)]
    failed: list[str] = []
    for case in named:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return [case.name for case in named], failed


def contracts() -> list[list[ContractCase]]:
    """Return the lifecycle contracts over the memory conversation store and reference stores."""
    return [
        conversation_store_lifecycle_contract(memory_conversation_store),
        run_store_lifecycle_contract(ReferenceManagedRunStore),
        approval_store_lifecycle_contract(ReferenceManagedApprovalStore),
    ]


class KeepsDeleted(MemoryConversationStore):
    """Its delete answers ok and keeps the unit."""

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Answer ok, delete nothing."""
        return "ok"


class IgnoresBefore(MemoryConversationStore):
    """Its prune ignores `before`."""

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Prune everything."""
        return await super().prune({**query, "before": 1e15}, scope=scope)


class IgnoresCursor(MemoryConversationStore):
    """Its list ignores the cursor."""

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """List from the start."""
        without = query.copy()
        without.pop("cursor", None)
        return await super().list(without, scope=scope)


class IgnoresScope(MemoryConversationStore):
    """Every method reads and writes the unscoped partition."""

    async def load(
        self, conversation_id: str, last: int, *, scope: ScopeShape | None = None
    ) -> Sequence[ConversationExchange]:
        """Load unscoped."""
        return await super().load(conversation_id, last)

    async def append(
        self,
        conversation_id: str,
        exchange: ConversationExchange,
        *,
        scope: ScopeShape | None = None,
    ) -> None:
        """Append unscoped."""
        await super().append(conversation_id, exchange)

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """List unscoped."""
        return await super().list(query)

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Prune unscoped."""
        return await super().prune(query)

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Delete unscoped."""
        return await super().delete(id)


class LenientPut(ReferenceManagedApprovalStore):
    """Its put accepts the empty tenant, though its first write method refuses it."""

    async def put(
        self, record: ApprovalRecord, *, scope: ScopeShape | None = None
    ) -> ApprovalWrite:
        """Put unscoped under the empty tenant."""
        empty = scope is not None and scope.get("tenant") == ""
        return await super().put(record, scope=None if empty else scope)


class Columns(ReferenceManagedRunStoreOf[RunRecordOf[JsonValue], RunWriteOf[JsonValue]]):
    """A run store that keeps only the object fields of a state, as typed columns would."""

    def __init__(self) -> None:
        """Start empty, on a clock at 0."""
        super().__init__(At(0))

    async def create(
        self, record: RunRecordOf[JsonValue], *, scope: ScopeShape | None = None
    ) -> Literal["ok", "conflict"]:
        """Store the record with its state rebuilt."""
        state = record.state
        rebuilt: JsonValue = {**state, "v": 1} if isinstance(state, dict) else {}
        return await super().create(replace(record, state=rebuilt), scope=scope)


class At:
    """A clock that always reads one time."""

    def __init__(self, time: int) -> None:
        """Read `time`."""
        self.time = time

    def now(self) -> int:
        """Return the time."""
        return self.time


class LifecycleContractsTest(OfflineAsyncTestCase):
    """the lifecycle contracts"""

    async def capability(
        self, prefix: str, plant: Callable[[Clock], MemoryConversationStore], count: int
    ) -> None:
        """Every case of `prefix` passes for each contract, and the planted store fails one."""
        for cases in contracts():
            names, failed = await outcomes(cases, prefix)
            self.assertGreater(len(names), 0, prefix)
            self.assertEqual(failed, [])
        names, failed = await outcomes(conversation_store_lifecycle_contract(plant), prefix)
        self.assertEqual(len(names), count)
        self.assertGreater(len(failed), 0)

    async def test_delete(self) -> None:
        """FR-GOV2: given a managed memory conversation store and reference managed run and
        approval stores, when delete is called twice on a unit and once on a leased run, then the
        delete cases pass: ok then missing, nothing of the unit read or listed, the others
        unchanged, the leased run's holder lost and acquire missing, an append after delete
        starting anew; a store whose delete keeps the unit fails them
        """
        await self.capability("delete:", KeepsDeleted, 2)

    async def test_prune(self) -> None:
        """FR-GOV3: given the managed stores with a clock the cases move, when prune runs with
        before, status and limit, then the prune cases pass: the units last written before the
        cut and their ids, ended runs by default and never running ones, approval units with a
        stored run and no answerable request, limit bounding each call, nothing the second time; a
        store whose prune ignores before fails them
        """
        await self.capability("prune:", IgnoresBefore, 2)

    async def test_list(self) -> None:
        """FR-GOV4: given 25 units at distinct and equal times, 10 labelled subject u1, when list
        is paged, filtered, written during a traversal and given invalid queries, then the list
        cases pass: pages of 7, 7, 7 and 4 by (updatedAt, id), each summary exactly id,
        updatedAt, labels and a run status, exact filters, each unit once, and rejections that
        change nothing; a store whose list ignores the cursor fails them
        """
        await self.capability("list", IgnoresCursor, 4)

    async def test_isolation(self) -> None:
        """FR-GOV5: given one managed store of each kind and the scopes A, B, none and the empty
        tenant, when the same ids are written under each and every method is called under A, then
        the isolation cases pass: each tenant reads, lists, prunes and deletes only its own units,
        a claim under B of A's run gives missing, and the empty tenant rejects; a store that
        ignores the scope fails them
        """
        await self.capability("isolation:", IgnoresScope, 3)
        # A store whose later write method accepts the empty tenant fails, though its first
        # refuses.
        empty = "isolation: the empty tenant rejects"

        def lenient(clock: Clock) -> ManagedApprovalStoreShape:
            return LenientPut(clock)

        self.assertEqual(
            await outcomes(approval_store_lifecycle_contract(lenient), empty), ([empty], [empty])
        )

    async def test_opaque_fields(self) -> None:
        """FR-GOV6: given opaqueFieldContract, reference run and approval stores with JsonValue
        slots, and a run store that rebuilds its state from typed fields, when the contract runs
        against each, then an envelope object, a string and a JSON array read back deep-equal
        through create, write, load, saveRun, loadRun, claimRun, put, get and answer, and the
        rebuilding store fails
        """
        passing = opaque_field_contract(runs=opaque_runs, approvals=OpaqueApprovals)
        names, failed = await outcomes(passing, "opaque fields:")
        self.assertEqual(len(names), 2)
        self.assertEqual(failed, [])

        rebuilding = await outcomes(opaque_field_contract(runs=Columns), "opaque fields:")
        self.assertEqual(len(rebuilding[1]), 1)

    async def test_extreme_times(self) -> None:
        """given a managed memory conversation store whose clock gives negative times or times
        that String writes in exponent form, when every conversation is listed one per page, then
        each page accepts the cursor the store issued and every conversation is listed once
        """
        # A Python clock gives integers (divergence D-20): no fractional time, and an integer
        # never writes in exponent form; 10**21 is where the reference's String would.
        for time in [-5, 10**21, 0]:
            store = memory_conversation_store(At(time))
            for id in ["a", "b", "c"]:
                await store.append(id, ConversationExchange(run_id=id, input="i", output="o"))
            listed: list[str] = []
            cursor: str | None = None
            while True:
                query: ListQueryShape = {"limit": 1}
                if cursor is not None:
                    query["cursor"] = cursor
                page = await store.list(query)
                listed.extend(item["id"] for item in page["items"])
                cursor = page.get("cursor")
                if cursor is None:
                    break
            self.assertEqual((time, listed), (time, ["a", "b", "c"]))
