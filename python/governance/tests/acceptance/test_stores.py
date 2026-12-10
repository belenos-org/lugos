# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/acceptance/stores.test.ts
"""FR-GOV9 to FR-GOV12, FR-GOV24 and FR-GOV29's rejections (ADR 0017, sections 2 to 4 and 6):
the managed store types, scoped views, `forget`, audited stores and the deletion order.

FR-GOV9's compile-time refusals are pyright's checks of the assignments below and runtime
refusals (divergence D-30).
"""

import inspect
import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from lugos.core import (
    ApprovalStore,
    Approved,
    Clock,
    Conversation,
    ConversationExchange,
    ConversationStore,
    Interrupted,
    LugosConfigError,
    LugosError,
    RunRecord,
    RunStore,
    SerializedRunState,
    run_state_from_json,
)
from lugos.governance import (
    AuditEntry,
    AuditOptions,
    CurrentKey,
    EncryptOptions,
    ForgetStores,
    Lifecycle,
    ListQuery,
    ManagedApprovalStore,
    ManagedConversationStore,
    ManagedRunStore,
    Scope,
    ScopedLifecycle,
    StoreSummary,
    audited,
    encrypted,
    forget,
    scoped,
)
from lugos.hitl import (
    AnswerInput,
    ApprovalDesk,
    DurableRuns,
    MemoryApprovalStore,
    MemoryRunStore,
    RecordOptions,
    ResumeReady,
    ResumeUnavailable,
    create_approvals,
    memory_approval_store,
    memory_run_store,
)
from lugos.testing import (
    ContractCase,
    MemoryConversationStore,
    OfflineAsyncTestCase,
    approval_store_contract,
    approval_store_lifecycle_contract,
    conversation_store_contract,
    conversation_store_lifecycle_contract,
    fixed_clock,
    memory_conversation_store,
    run_store_contract,
    run_store_lifecycle_contract,
    seeded_random,
)

from ..support.aes_gcm import AesGcm
from ..support.runs import (
    DAY,
    LEASE_MS,
    MovableClock,
    approved_run,
    call_turn,
    collect,
    interrupts_in,
    scripted,
    write_tool,
)


def state(run_id: str, agent: str) -> SerializedRunState:
    """Return a run state of one user message, `agent` as its agent's name."""
    return run_state_from_json(
        {
            "version": 1,
            "runId": run_id,
            "agent": agent,
            "messages": [{"role": "user", "content": [{"type": "text", "text": agent}]}],
            "step": 1,
            "usage": {"inputTokens": 1, "outputTokens": 0},
            "pendingToolCalls": [],
            "toolResults": [],
            "approvals": [],
        }
    )


def ended(run_id: str, mark: str) -> RunRecord:
    """Return an ended run record at version 0."""
    return RunRecord(
        run_id=run_id, state=state(run_id, mark), status="ended", version=0, journal=()
    )


@dataclass(frozen=True, slots=True)
class Stores:
    """A fresh memory store of each kind."""

    runs: MemoryRunStore
    approvals: MemoryApprovalStore
    conversations: MemoryConversationStore


def memory_stores(clock: Clock) -> Stores:
    """Return a fresh memory store of each kind over `clock`."""
    return Stores(
        memory_run_store(clock), memory_approval_store(clock), memory_conversation_store(clock)
    )


async def listed(
    store: Lifecycle, scope: Scope | None = None, labels: Mapping[str, str] | None = None
) -> list[StoreSummary]:
    """Return every summary of `store` under `scope`, with `labels` when given."""
    query: ListQuery = {"limit": 1_000}
    if labels is not None:
        query["labels"] = labels
    return list((await store.list(query, scope=scope))["items"])


async def passes(cases: Sequence[ContractCase]) -> list[str]:
    """Run every contract case; return the failures, each named."""
    failures: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError as error:
            failures.append(f"{case.name}: {error}")
    return failures


def untyped(function: Callable[..., object]) -> Callable[..., object]:
    """Return `function` untyped, so that pyright lets a misuse through to its runtime refusal."""
    return function


class UnusedKeys:
    """A key ring the test never reaches."""

    async def current(self, scope: Scope | None) -> CurrentKey:
        """Reject: the key ring is unused."""
        raise RuntimeError("unused")

    def by_id(self, id: str, scope: Scope | None) -> bytes | None:
        """Return no key."""
        return None


class StoresTest(OfflineAsyncTestCase):
    """Managed store types, scoped views and forget."""

    async def test_types(self) -> None:
        """FR-GOV9: given type tests in @lugos/governance, when they compile, then the memory stores
        are managed stores and core stores, each managed type fits its lifecycle contract, and a
        view refuses a scope argument and is refused by scoped
        """
        stores = memory_stores(fixed_clock(0))
        runs: ManagedRunStore = stores.runs
        approvals: ManagedApprovalStore = stores.approvals
        conversations: ManagedConversationStore = stores.conversations
        core: tuple[RunStore, ApprovalStore, ConversationStore] = (
            stores.runs,
            stores.approvals,
            stores.conversations,
        )
        self.assertEqual(len(core), 3)
        self.assertGreater(len(run_store_lifecycle_contract(lambda _clock: runs)), 0)
        self.assertGreater(len(approval_store_lifecycle_contract(lambda _clock: approvals)), 0)
        self.assertGreater(
            len(conversation_store_lifecycle_contract(lambda _clock: conversations)), 0
        )

        clock, keys = fixed_clock(0), EncryptOptions(keys=UnusedKeys(), aead=AesGcm)
        sealed: tuple[ManagedRunStore, ManagedApprovalStore, ManagedConversationStore] = (
            encrypted(memory_run_store(clock, opaque=True), keys),
            encrypted(memory_approval_store(clock, opaque=True), keys),
            encrypted(memory_conversation_store(clock), keys),
        )
        self.assertEqual(len(sealed), 3)

        view = scoped(runs, {"tenant": "A"})
        with self.assertRaises(LugosConfigError):
            untyped(encrypted)(view, keys)
        as_core: RunStore = view
        self.assertNotIn("scope", inspect.signature(as_core.load).parameters)
        misuse = untyped(scoped)
        with self.assertRaises(LugosConfigError):
            misuse(view, {"tenant": "B"})
        with self.assertRaises(LugosConfigError):
            misuse(scoped(approvals, {}), {"tenant": "B"})

    async def test_views(self) -> None:
        """FR-GOV10: given scoped views of tenant A with labels subject u1 over a memory store of
        each kind, and 200 seeded interleavings over views of A, B, C and the unscoped store, when
        the store contracts run against the views, a durable run with an approval goes through
        them, and the interleavings run, then every case passes, the run, its approvals and its
        exchange are in tenant A with the labels, and each tenant matches its own model
        """
        scope: Scope = {"tenant": "A", "labels": {"subject": "u1"}}
        clock = fixed_clock(0)
        cases = [
            *run_store_contract(lambda: scoped(memory_run_store(clock), scope)),
            *approval_store_contract(lambda: scoped(memory_approval_store(clock), scope)),
            *conversation_store_contract(lambda: scoped(memory_conversation_store(clock), scope)),
        ]
        self.assertEqual(await passes(cases), [])

        backing = memory_stores(MovableClock(1_000))
        approved = await approved_run(
            runs=scoped(backing.runs, scope),
            approvals=scoped(backing.approvals, scope),
            conversations=scoped(backing.conversations, scope),
            clock=MovableClock(1_000),
            prefix="run-",
            conversation_id="c1",
        )
        self.assertEqual(approved.result.stop_reason, "end")
        for store in (backing.runs, backing.approvals):
            items = await listed(store, {"tenant": "A"})
            self.assertEqual(
                [(item["id"], item["labels"]) for item in items],
                [(approved.run_id, {"subject": "u1"})],
            )
            self.assertEqual(await listed(store), [])
        items = await listed(backing.conversations, {"tenant": "A"})
        self.assertEqual([(i["id"], i["labels"]) for i in items], [("c1", {"subject": "u1"})])
        self.assertEqual(await backing.conversations.load("c1", 10), [])

        await self._interleavings()

    async def test_forget(self) -> None:
        """FR-GOV11: given views of subjects u1 and u2 in tenant A and of u1 in tenant B, each with
        a durable run, its approval and an exchange, and stores that record their deletes, when
        forget runs for u1 in A, then with empty labels, then every record of u1 in A is gone, runs
        first, the ids are returned per kind, the others are unchanged, and empty labels reject and
        delete nothing
        """
        clock = MovableClock(1_000)
        order: list[str] = []
        runs = RecordingRuns(clock, order)
        approvals = RecordingApprovals(clock, order)
        conversations = RecordingConversations(clock, order)
        stores = ForgetStores(runs=runs, approvals=approvals, conversations=conversations)
        run_ids: list[str] = []
        for index, (tenant, subject) in enumerate([("A", "u1"), ("A", "u2"), ("B", "u1")]):
            scope: Scope = {"tenant": tenant, "labels": {"subject": subject}}
            approved = await approved_run(
                runs=scoped(runs, scope),
                approvals=scoped(approvals, scope),
                conversations=scoped(conversations, scope),
                clock=clock,
                prefix=f"run{index}-",
                conversation_id=f"c-{subject}",
            )
            run_ids.append(approved.run_id)

        async def others() -> list[list[StoreSummary]]:
            return [
                await listed(store, {"tenant": tenant}, {"subject": subject})
                for tenant, subject in [("A", "u2"), ("B", "u1")]
                for store in (runs, approvals, conversations)
            ]

        before = await others()

        forgotten = await forget(stores, labels={"subject": "u1"}, scope={"tenant": "A"})

        self.assertEqual(
            (forgotten.runs, forgotten.approvals, forgotten.conversations),
            ([run_ids[0]], [run_ids[0]], ["c-u1"]),
        )
        self.assertEqual(order, ["run", "approval", "conversation"])
        for store in (runs, approvals, conversations):
            self.assertEqual(await listed(store, {"tenant": "A"}, {"subject": "u1"}), [])
        self.assertIsNone(await runs.load(run_ids[0], scope={"tenant": "A"}))
        self.assertEqual(await others(), before)

        with self.assertRaises(LugosConfigError):
            await forget(stores, labels={}, scope={"tenant": "A"})
        with self.assertRaises(LugosConfigError):
            await forget(stores, labels={})
        self.assertEqual(order, ["run", "approval", "conversation"])
        self.assertEqual(await others(), before)

    async def test_audited(self) -> None:
        """FR-GOV12: given audited stores of each kind under a view of tenant A, with a recording
        sink and then a rejecting one, when delete, prune and every other method are called, then
        the sink receives store.deleted ok then missing and store.pruned with its count and before,
        nothing else, each method returns what the store returns, and a rejecting sink makes delete
        reject with audit_failed after the deletion
        """
        entries: list[AuditEntry] = []
        options = AuditOptions(sink=entries.append, clock=fixed_clock(500), actor="ops")
        backing = memory_stores(fixed_clock(100))
        a: Scope = {"tenant": "A"}
        runs = scoped(audited(backing.runs, options), a)
        approvals = scoped(audited(backing.approvals, options), a)
        conversations = scoped(audited(backing.conversations, options), a)

        for id in ("x", "y"):
            self.assertEqual(await runs.create(ended(id, id)), "ok")
            await approvals.save_run(id, state(id, id))
            await conversations.append(id, ConversationExchange(run_id=id, input=id, output=id))
        self.assertEqual(await runs.load("y"), await backing.runs.load("y", scope=a))
        self.assertEqual(
            await approvals.load_run("y"), await backing.approvals.load_run("y", scope=a)
        )
        self.assertEqual(await approvals.for_run("y"), [])
        self.assertEqual(await approvals.pending_for(), [])
        self.assertEqual(
            await conversations.load("y", 5), await backing.conversations.load("y", 5, scope=a)
        )
        self.assertEqual(
            await runs.list({"limit": 10}), await backing.runs.list({"limit": 10}, scope=a)
        )
        self.assertEqual(entries, [])

        views: list[tuple[Literal["run", "approval", "conversation"], ScopedLifecycle]] = [
            ("run", runs),
            ("approval", approvals),
            ("conversation", conversations),
        ]
        for kind, view in views:
            entries.clear()
            self.assertEqual(await view.delete("x"), "ok")
            self.assertEqual(await view.delete("x"), "missing")
            self.assertEqual(await view.prune({"before": 200}), ["y"])
            who: AuditEntry = {
                "type": "store.deleted",
                "at": 500,
                "actor": "ops",
                "tenant": "A",
                "store": kind,
            }
            self.assertEqual(
                entries,
                [
                    {**who, "type": "store.deleted", "id": "x", "outcome": "ok"},
                    {**who, "type": "store.deleted", "id": "x", "outcome": "missing"},
                    {**who, "type": "store.pruned", "count": 1, "before": 200},
                ],
            )

        # An unscoped call touches the unscoped partition: its entry names no tenant, even when the
        # wrapper's options name one.
        entries.clear()
        acme = audited(
            backing.runs, AuditOptions(sink=entries.append, clock=fixed_clock(500), tenant="acme")
        )
        self.assertEqual(await acme.delete("x"), "missing")
        await acme.prune({"before": 200})
        self.assertEqual(["tenant" in entry for entry in entries], [False, False])
        entries.clear()
        await acme.delete("x", scope=a)
        self.assertEqual([dict(entry).get("tenant") for entry in entries], ["A"])

        outage = RuntimeError("sink down")

        async def refuse(_entry: AuditEntry) -> None:
            raise outage

        failing = scoped(
            audited(backing.runs, AuditOptions(sink=refuse, clock=fixed_clock(500))), a
        )
        await failing.create(ended("z", "z"))
        with self.assertRaises(LugosError) as refused:
            await failing.delete("z")
        self.assertEqual(
            (type(refused.exception).__name__, refused.exception.code),
            ("LugosError", "audit_failed"),
        )
        self.assertIs(refused.exception.__cause__, outage)
        self.assertIsNone(await backing.runs.load("z", scope=a))

    async def test_deletion_order(self) -> None:
        """FR-GOV24: given a durable and a non-durable desk over managed memory stores, each with
        an interrupted run whose requests are answered, one approved and one expired, when (a) the
        documented sweep runs, (b) forget runs by the runs' labels, (c) the approval store alone is
        pruned, then after (a) and (b) resumeOptions answers missing, never unrecorded, and the
        durable desk's record rejects and writes nothing; after (c) the durable run is intact and
        ready
        """
        before = 10_000
        a: Scope = {"tenant": "A"}

        swept = await desk_world()
        pruned = await swept.stores.runs.prune(
            {"before": before, "status": ["interrupted"]}, scope=a
        )
        self.assertEqual(pruned, [swept.durable_run])
        for id in pruned:
            await swept.stores.approvals.delete(id, scope=a)
        self.assertEqual(
            await swept.stores.approvals.prune({"before": before}, scope=a), [swept.plain_run]
        )
        await swept.stores.conversations.prune({"before": before}, scope=a)

        forgotten = await desk_world()
        stores = forgotten.stores
        await forget(
            ForgetStores(
                runs=stores.runs, approvals=stores.approvals, conversations=stores.conversations
            ),
            labels={"subject": "u1"},
            scope=a,
        )

        for world in (swept, forgotten):
            for desk, run_id in (
                (world.durable, world.durable_run),
                (world.plain, world.plain_run),
            ):
                self.assertEqual(
                    await desk.resume_options(run_id), ResumeUnavailable(reason="missing")
                )
            with self.assertRaises(LugosConfigError):
                await world.durable.record(
                    world.durable_asked, RecordOptions(assignees=["ana"], ttl_ms=DAY)
                )
            for store in (world.stores.runs, world.stores.approvals):
                self.assertEqual(await listed(store, a), [])

        only = await desk_world()
        await only.stores.approvals.prune({"before": before}, scope=a)
        self.assertEqual(len(await only.stores.approvals.for_run(only.durable_run, scope=a)), 2)
        record = await only.stores.runs.load(only.durable_run, scope=a)
        self.assertEqual(None if record is None else record.status, "interrupted")
        self.assertIsInstance(await only.durable.resume_options(only.durable_run), ResumeReady)

    async def test_rejections(self) -> None:
        """FR-GOV29: given the memory stores, the audited and encrypted wrappers and forget, when
        prune is called with no before, NaN or Infinity, and forget with empty labels, then each
        rejects with LugosConfigError and deletes nothing
        """
        entries: list[AuditEntry] = []
        options = AuditOptions(sink=entries.append, clock=fixed_clock(0))
        keys = EncryptOptions(keys=UnusedKeys(), aead=AesGcm)
        plain = memory_stores(fixed_clock(0))
        stores: list[Lifecycle] = [
            plain.runs,
            plain.approvals,
            plain.conversations,
            audited(memory_run_store(fixed_clock(0)), options),
            audited(memory_approval_store(fixed_clock(0)), options),
            audited(memory_conversation_store(fixed_clock(0)), options),
            encrypted(memory_run_store(fixed_clock(0), opaque=True), keys),
            encrypted(memory_approval_store(fixed_clock(0), opaque=True), keys),
            encrypted(memory_conversation_store(fixed_clock(0)), keys),
        ]
        await plain.conversations.append(
            "c", ConversationExchange(run_id="r", input="i", output="o")
        )
        for store in stores:
            # `before` is required: lugos has no default retention period.
            unbounded = untyped(store.prune)({})
            assert inspect.isawaitable(unbounded)
            with self.assertRaises(LugosConfigError):
                await unbounded
            with self.assertRaises(LugosConfigError):
                await store.prune({"before": math.nan})
            with self.assertRaises(LugosConfigError):
                await store.prune({"before": math.inf})
        with self.assertRaises(LugosConfigError):
            await forget(
                ForgetStores(
                    runs=plain.runs, approvals=plain.approvals, conversations=plain.conversations
                ),
                labels={},
            )
        self.assertEqual(entries, [])
        self.assertEqual(len(await listed(plain.conversations)), 1)

    async def _interleavings(self) -> None:
        """Run 200 seeded interleavings of writes, reads, lists, deletes and prunes over views of
        tenants A, B and C and the unscoped store, for each kind; after each operation, every
        partition of the kind reads exactly what its own model holds.
        """
        random = seeded_random(1414)
        tenants = ["A", "B", "C", None]
        for round in range(200):
            clock = MovableClock(0)
            stores = memory_stores(clock)
            models: dict[tuple[str, str | None], dict[str, tuple[int, list[str]]]] = {}
            for step in range(15):
                clock.time += 1
                now = clock.time
                kind = random.pick(["run", "approval", "conversation"])
                tenant = random.pick(tenants)
                surface = Surface(stores, kind, tenant)
                held = models.setdefault((kind, tenant), {})
                id = random.pick(["x", "y", "z"])
                operation = random.pick(["write", "write", "read", "list", "delete", "prune"])
                where = f"round {round}, step {step}: {operation} {kind} {id} in {tenant or '-'}"
                if operation == "write":
                    mark = f"{tenant or '-'}:{round}:{step}"
                    wrote = await surface.write(id, mark)
                    previous = held.get(id)
                    if kind == "run" and previous is not None:
                        self.assertFalse(wrote, where)
                    elif kind == "conversation":
                        held[id] = (now, [*([] if previous is None else previous[1]), mark])
                    else:
                        held[id] = (now, [mark])
                elif operation == "read":
                    self.assertEqual(await surface.read(id), held.get(id, (0, []))[1], where)
                elif operation == "delete":
                    expected = "ok" if held.pop(id, None) is not None else "missing"
                    self.assertEqual(await surface.store.delete(id), expected, where)
                elif operation == "prune":
                    cut = random.int(0, now + 1)
                    old = [key for key, (at, _) in held.items() if at < cut]
                    for key in old:
                        del held[key]
                    deleted = await surface.store.prune({"before": cut})
                    self.assertEqual(sorted(deleted), sorted(old), where)
                for other in tenants:
                    seen = Surface(stores, kind, other)
                    expected_model = models.setdefault((kind, other), {})
                    page = await seen.store.list({"limit": 1_000})
                    ids = [item["id"] for item in page["items"]]
                    self.assertEqual(sorted(ids), sorted(expected_model), f"{where}; list")
                    for key in ("x", "y", "z"):
                        self.assertEqual(
                            await seen.read(key),
                            expected_model.get(key, (0, []))[1],
                            f"{where}; read of {other or '-'}",
                        )


class Surface:
    """One kind of store, through a view of `tenant` or unscoped: a write, a read, its lifecycle."""

    def __init__(self, stores: Stores, kind: str, tenant: str | None) -> None:
        """Pick the store of `kind`, through a view of `tenant` when one is given."""
        self._kind = kind
        scope: Scope = {} if tenant is None else {"tenant": tenant}
        self._runs = stores.runs if tenant is None else scoped(stores.runs, scope)
        self._approvals = stores.approvals if tenant is None else scoped(stores.approvals, scope)
        self._conversations = (
            stores.conversations if tenant is None else scoped(stores.conversations, scope)
        )
        self.store: ScopedLifecycle = (
            self._runs
            if kind == "run"
            else self._approvals
            if kind == "approval"
            else self._conversations
        )

    async def write(self, id: str, mark: str) -> bool:
        """Write `mark` under `id`; False when a run store refused it."""
        if self._kind == "run":
            return await self._runs.create(ended(id, mark)) == "ok"
        if self._kind == "approval":
            await self._approvals.save_run(id, state(id, mark))
            return True
        exchange = ConversationExchange(run_id=mark, input=mark, output=mark)
        await self._conversations.append(id, exchange)
        return True

    async def read(self, id: str) -> list[str]:
        """Return the marks held under `id`."""
        if self._kind == "run":
            found = await self._runs.load(id)
            return [] if found is None else [found.state.agent]
        if self._kind == "approval":
            stored = await self._approvals.load_run(id)
            return [] if stored is None else [stored.state.agent]
        exchanges = await self._conversations.load(id, 100)
        return [str(exchange.input) for exchange in exchanges]


class RecordingRuns(MemoryRunStore):
    """A memory run store whose `delete` records its kind in `order` before deleting."""

    def __init__(self, clock: Clock, order: list[str]) -> None:
        """Start empty."""
        super().__init__(clock)
        self._order = order

    async def delete(self, id: str, *, scope: Scope | None = None) -> Literal["ok", "missing"]:
        """Record, then delete."""
        self._order.append("run")
        return await super().delete(id, scope=scope)


class RecordingApprovals(MemoryApprovalStore):
    """A memory approval store whose `delete` records its kind in `order` before deleting."""

    def __init__(self, clock: Clock, order: list[str]) -> None:
        """Start empty."""
        super().__init__(clock)
        self._order = order

    async def delete(self, id: str, *, scope: Scope | None = None) -> Literal["ok", "missing"]:
        """Record, then delete."""
        self._order.append("approval")
        return await super().delete(id, scope=scope)


class RecordingConversations(MemoryConversationStore):
    """A memory conversation store whose `delete` records its kind in `order` before deleting."""

    def __init__(self, clock: Clock, order: list[str]) -> None:
        """Start empty."""
        super().__init__(clock)
        self._order = order

    async def delete(self, id: str, *, scope: Scope | None = None) -> Literal["ok", "missing"]:
        """Record, then delete."""
        self._order.append("conversation")
        return await super().delete(id, scope=scope)


class _Lease:
    def next(self) -> str:
        return "lease"


@dataclass(frozen=True, slots=True, kw_only=True)
class DeskWorld:
    """Managed memory stores with two interrupted runs of subject u1 in tenant A."""

    stores: Stores
    durable: ApprovalDesk
    plain: ApprovalDesk
    durable_run: str
    durable_asked: list[Interrupted]
    plain_run: str


async def desk_world() -> DeskWorld:
    """Return managed memory stores with two interrupted runs of subject u1 in tenant A, one under
    a durable desk and one under a non-durable desk, each with two requests: one approved, one
    expired.
    """
    clock = MovableClock(1_000)
    stores = memory_stores(clock)
    scope: Scope = {"tenant": "A", "labels": {"subject": "u1"}}
    runs, approvals = scoped(stores.runs, scope), scoped(stores.approvals, scope)
    conversations = scoped(stores.conversations, scope)
    leases = DurableRuns(store=runs, ids=_Lease(), lease_ms=LEASE_MS)
    durable = create_approvals(store=approvals, clock=clock, runs=leases)
    plain = create_approvals(store=approvals, clock=clock)
    tools = [write_tool("send"), write_tool("publish")]

    async def interrupted(
        prefix: str, durable_run: bool, desk: ApprovalDesk
    ) -> tuple[str, list[Interrupted]]:
        agent = scripted(tools, [call_turn(["send", "publish"])], clock, prefix)
        conversation = Conversation(store=conversations, id=f"{prefix}c")
        port = durable.durable_run() if durable_run else None
        handle = agent.run("Send and publish.", durable=port, conversation=conversation)
        asked = interrupts_in(await collect(handle))
        assert len(asked) == 2
        await desk.record(asked, RecordOptions(assignees=["ana"], ttl_ms=1_000))
        approved = AnswerInput(actor="ana", answer=Approved())
        answered = await desk.answer(asked[0].request.request_id, approved)
        assert answered.kind == "ok"
        return asked[0].state.run_id, asked

    durable_run, durable_asked = await interrupted("d-", True, durable)
    plain_run, _ = await interrupted("p-", False, plain)
    clock.time = 5_000
    return DeskWorld(
        stores=stores,
        durable=durable,
        plain=plain,
        durable_run=durable_run,
        durable_asked=durable_asked,
        plain_run=plain_run,
    )
