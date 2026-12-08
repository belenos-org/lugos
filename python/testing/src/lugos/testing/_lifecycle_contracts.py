# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Runner-agnostic contract suites for managed stores (ADR 0017, sections 3 to 5).

Deletion, pruning, listing and tenant isolation: one shared set of cases over a fixture per kind.
A case raises `AssertionError` naming the broken rule; the cases import no test runner.
"""

import inspect
import math
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, replace
from functools import partial
from typing import Generic, Protocol, TypeVar

from lugos.core import (
    ApprovalUpdate,
    Clock,
    ConversationExchange,
    JournalEntry,
    Lease,
    Returned,
    RunRecord,
    RunStatus,
    RunWrite,
    StopEnd,
)

from ._contracts import ContractCase
from ._managed import (
    LifecycleShape,
    ListQueryShape,
    ManagedApprovalStoreShape,
    ManagedConversationStoreShape,
    ManagedRunStoreShape,
    PruneQueryShape,
    ScopeShape,
    SummaryShape,
)
from ._store_contracts import REQUEST, run_state

Store = TypeVar("Store", bound=LifecycleShape)
Store_contra = TypeVar("Store_contra", bound=LifecycleShape, contravariant=True)

_A: ScopeShape = {"tenant": "A"}
_B: ScopeShape = {"tenant": "B"}
_FAR = 10**12
_Call = Callable[[], Awaitable[object]]


def _same(what: str, actual: object, expected: object) -> None:
    if actual != expected:
        raise AssertionError(f"{what}: expected {expected!r}, got {actual!r}")


def _ok(what: str, kind: str) -> None:
    if kind != "ok":
        raise AssertionError(f"{what} gave {kind}, not ok")


async def _rejects(what: str, call: _Call) -> None:
    try:
        await call()
    except Exception:
        return
    raise AssertionError(f"{what} returned instead of raising")


class _Moving:
    """A clock the case moves with `at`."""

    def __init__(self) -> None:
        self.time = 0

    def now(self) -> int:
        return self.time

    def at(self, time: int) -> int:
        self.time = time
        return time


class _Write(Protocol[Store_contra]):
    def __call__(
        self, store: Store_contra, id: str, mark: str, scope: ScopeShape | None, variant: int, /
    ) -> Awaitable[None]: ...


@dataclass(frozen=True, slots=True, kw_only=True)
class _Fixture(Generic[Store]):
    """How the shared cases write and read one unit of a store kind."""

    write: _Write[Store]
    """Writes unit `id`, holding `mark`, through every write method; `variant` picks a status."""
    read: Callable[[Store, str, ScopeShape | None], Awaitable[object]]
    """Reads unit `id` through every read method."""
    calls: Callable[[Store, ScopeShape], Sequence[_Call]]
    """Calls every port method once under the scope, for the empty-tenant case."""
    claim: Callable[[Store, str, ScopeShape | None], Awaitable[str]] | None = None
    """Claims unit `id` (`acquire`, `claim_run`) and returns the outcome's kind."""
    statuses: Sequence[RunStatus] = ()
    """The status of each `variant`, for run stores."""


async def _fresh(make: Callable[[Clock], Store | Awaitable[Store]]) -> tuple[Store, _Moving]:
    clock = _Moving()
    made = make(clock)
    return (await made if inspect.isawaitable(made) else made), clock


async def _list_all(store: LifecycleShape, scope: ScopeShape | None = None) -> list[SummaryShape]:
    items: list[SummaryShape] = []
    cursor: str | None = None
    while True:
        query: ListQueryShape = {"limit": 1_000}
        if cursor is not None:
            query["cursor"] = cursor
        page = await store.list(query, scope=scope)
        items.extend(page["items"])
        cursor = page.get("cursor")
        if cursor is None:
            return items


async def _ids(store: LifecycleShape, scope: ScopeShape | None = None) -> list[str]:
    return [item["id"] for item in await _list_all(store, scope)]


def _ids_of(items: Sequence[SummaryShape]) -> list[str]:
    return [item["id"] for item in items]


def _lifecycle_cases(
    make: Callable[[Clock], Store | Awaitable[Store]], fixture: _Fixture[Store]
) -> list[ContractCase]:
    """Return the shared cases of the three lifecycle contracts."""

    async def twenty_five() -> tuple[Store, _Moving, list[SummaryShape]]:
        """25 units at distinct and equal times, 10 labelled `subject: u1`; their summaries."""
        store, clock = await _fresh(make)
        expected: list[SummaryShape] = []
        for index in range(25):
            id = f"r{24 - index:02d}"
            updated_at = clock.at(100 + 10 * (index // 3))
            labels = {"subject": "u1"} if index % 5 < 2 else {}
            await fixture.write(store, id, id, {"labels": labels}, index)
            summary: SummaryShape = {"id": id, "updated_at": updated_at, "labels": labels}
            if fixture.statuses:
                summary["status"] = fixture.statuses[index % len(fixture.statuses)]
            expected.append(summary)
        expected.sort(key=lambda item: (item["updated_at"], item["id"]))
        return store, clock, expected

    async def write(store: Store, id: str) -> None:
        await fixture.write(store, id, id, None, 0)

    async def delete() -> None:
        store, clock = await _fresh(make)
        clock.at(100)
        await write(store, "a")
        await write(store, "b")
        absent = await fixture.read(store, "never-written", None)
        other = await fixture.read(store, "b", None)
        _same("delete", await store.delete("a"), "ok")
        _same("second delete", await store.delete("a"), "missing")
        _same("reads of the deleted unit", await fixture.read(store, "a", None), absent)
        _same("reads of the other unit", await fixture.read(store, "b", None), other)
        _same("listed ids", await _ids(store), ["b"])

    async def prune() -> None:
        store, clock = await _fresh(make)
        clock.at(100)
        await write(store, "a")
        await write(store, "b")
        clock.at(300)
        await write(store, "c")
        _same("deleted ids", sorted(await store.prune({"before": 200})), ["a", "b"])
        _same("ids left", await _ids(store), ["c"])
        _same("second prune", list(await store.prune({"before": 200})), [])

    async def prune_limit() -> None:
        store, clock = await _fresh(make)
        clock.at(100)
        for id in ["a", "b", "c"]:
            await write(store, id)
        deleted: list[str] = []
        for _ in range(3):
            page = await store.prune({"before": 200, "limit": 1})
            if len(page) != 1:
                raise AssertionError(f"prune with limit 1 deleted {list(page)}")
            deleted.extend(page)
        _same("deleted ids", sorted(deleted), ["a", "b", "c"])
        _same("fourth prune", list(await store.prune({"before": 200, "limit": 1})), [])

    async def pages() -> None:
        store, _, expected = await twenty_five()
        pages: list[Sequence[SummaryShape]] = []
        cursor: str | None = None
        while True:
            query: ListQueryShape = {"limit": 7}
            if cursor is not None:
                query["cursor"] = cursor
            page = await store.list(query)
            pages.append(page["items"])
            cursor = page.get("cursor")
            if cursor is None or len(pages) >= 10:
                break
        _same("page sizes", [len(page) for page in pages], [7, 7, 7, 4])
        flat = [item for page in pages for item in page]
        _same("summaries", flat, expected)
        keys = {"id", "labels", "updated_at", *(("status",) if fixture.statuses else ())}
        for item in flat:
            _same(f"keys of {item['id']}", set(item), keys)

    async def filters() -> None:
        store, _, expected = await twenty_five()
        u1 = {"subject": "u1"}
        cases: list[tuple[ListQueryShape, Callable[[SummaryShape], bool]]] = [
            ({"limit": 1_000, "labels": u1}, lambda item: item["labels"] == u1),
            ({"limit": 1_000, "updated_before": 130}, lambda item: item["updated_at"] < 130),
            ({"limit": 1_000, "updated_after": 130}, lambda item: item["updated_at"] >= 130),
        ]
        if fixture.statuses:
            interrupted = "interrupted"
            cases.append(
                (
                    {"limit": 1_000, "status": [interrupted]},
                    lambda i: i.get("status") == interrupted,
                )
            )
            cases.append(
                (
                    {"limit": 1_000, "status": ["ended", "running"]},
                    lambda i: i.get("status") != interrupted,
                )
            )
        for query, keep in cases:
            page = await store.list(query)
            expected_ids = _ids_of([item for item in expected if keep(item)])
            _same(f"ids for {query!r}", _ids_of(page["items"]), expected_ids)

    async def traversal() -> None:
        store, clock, expected = await twenty_five()
        first = await store.list({"limit": 7})
        clock.at(1_000)
        await write(store, "new")
        seen = _ids_of(first["items"])
        cursor = first.get("cursor")
        while cursor is not None and len(seen) < 100:
            page = await store.list({"limit": 7, "cursor": cursor})
            seen.extend(_ids_of(page["items"]))
            cursor = page.get("cursor")
        others = sorted(id for id in seen if id != "new")
        _same("every other unit once", others, sorted(_ids_of(expected)))
        if "new" not in seen:
            raise AssertionError("the unit written during the traversal is missing")

    async def invalid() -> None:
        store, clock = await _fresh(make)
        clock.at(100)
        await write(store, "a")
        lists: list[ListQueryShape] = [
            {"limit": 0},
            {"limit": 1_001},
            {"limit": 7, "cursor": "forged"},
            {"limit": 7, "updated_before": math.nan},
            {"limit": 7, "updated_after": math.inf},
        ]
        for list_query in lists:
            await _rejects(f"list({list_query!r})", partial(store.list, list_query))
        prunes: list[PruneQueryShape] = [
            {"before": 200, "limit": 0},
            {"before": math.nan},
            {"before": math.inf},
        ]
        for prune_query in prunes:
            await _rejects(f"prune({prune_query!r})", partial(store.prune, prune_query))
        _same("ids after the invalid queries", await _ids(store), ["a"])

    async def isolation_reads() -> None:
        store, clock = await _fresh(make)
        clock.at(100)
        absent = await fixture.read(store, "never-written", None)
        snapshots: dict[str, object] = {}
        for name, scope in [("B", _B), ("A", _A), ("none", None)]:
            await fixture.write(store, "x", name, scope, 0)
            snapshots[name] = await fixture.read(store, "x", scope)
        await fixture.write(store, "only-a", "A", _A, 0)
        _same("x under B", await fixture.read(store, "x", _B), snapshots["B"])
        _same("x under A", await fixture.read(store, "x", _A), snapshots["A"])
        _same("x unscoped", await fixture.read(store, "x", None), snapshots["none"])
        _same("only-a under B", await fixture.read(store, "only-a", _B), absent)
        _same("only-a unscoped", await fixture.read(store, "only-a", None), absent)
        if fixture.claim is not None:
            claimed = await fixture.claim(store, "only-a", _B)
            _same("a claim of only-a under B", claimed, "missing")

    async def isolation_lifecycle() -> None:
        store, clock = await _fresh(make)
        clock.at(100)
        for id, scope in [("a1", _A), ("b1", _B), ("n1", None)]:
            await fixture.write(store, id, id, scope, 0)
            await fixture.write(store, "p", id, scope, 0)

        async def reads() -> list[object]:
            return [
                await fixture.read(store, "b1", _B),
                await fixture.read(store, "p", _B),
                await fixture.read(store, "n1", None),
                await fixture.read(store, "p", None),
            ]

        others = await reads()
        _same("ids under A", await _ids(store, _A), ["a1", "p"])
        _same("unscoped ids", await _ids(store), ["n1", "p"])
        _same("delete of B's unit under A", await store.delete("b1", scope=_A), "missing")
        # A delete that drops the tenant removes the unscoped `p` instead of A's.
        _same("delete of A's p", await store.delete("p", scope=_A), "ok")
        _same("ids under A after the delete", await _ids(store, _A), ["a1"])
        _same("units of B and unscoped after the delete", await reads(), others)
        await fixture.write(store, "p", "a1", _A, 0)
        pruned = await store.prune({"before": 200}, scope=_A)
        _same("prune under A", sorted(pruned), ["a1", "p"])
        _same("ids of B", await _ids(store, _B), ["b1", "p"])
        _same("units of B and unscoped", await reads(), others)

    async def empty_tenant() -> None:
        store, clock = await _fresh(make)
        clock.at(100)
        empty: ScopeShape = {"tenant": ""}
        # Every method alone: each call must raise.
        calls: list[_Call] = [
            *fixture.calls(store, empty),
            lambda: store.list({"limit": 1}, scope=empty),
            lambda: store.prune({"before": 200}, scope=empty),
            lambda: store.delete("a", scope=empty),
        ]
        for index, call in enumerate(calls):
            await _rejects(f"method {index + 1} under the empty tenant", call)

    return [
        ContractCase(
            name="delete: gives ok, then missing; no method reads or lists the deleted unit, and"
            " the others are unchanged",
            run=delete,
        ),
        ContractCase(
            name="prune: deletes the units last written before `before` and returns their ids; a"
            " second identical prune deletes nothing",
            run=prune,
        ),
        ContractCase(name="prune: `limit` bounds the units one prune deletes", run=prune_limit),
        ContractCase(
            name="list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once,"
            " the last page without a cursor, and each summary only id, updatedAt, labels and a"
            " run status",
            run=pages,
        ),
        ContractCase(
            name="list: each filter (labels, updatedBefore, updatedAfter, a run status) returns"
            " exactly the matching units",
            run=filters,
        ),
        ContractCase(
            name="list: a unit written during a traversal is returned at least once, and every"
            " other exactly once",
            run=traversal,
        ),
        ContractCase(
            name="list and prune: an invalid limit, cursor or time rejects and changes nothing",
            run=invalid,
        ),
        ContractCase(
            name="isolation: the same id under tenants A, B and none names three units, and every"
            " read under one tenant returns only its own",
            run=isolation_reads,
        ),
        ContractCase(
            name="isolation: list, prune and delete under tenant A see and change only its units,"
            " and an unscoped list returns only the unscoped units",
            run=isolation_lifecycle,
        ),
        ContractCase(name="isolation: the empty tenant rejects", run=empty_tenant),
    ]


_RUN_STATUSES: Sequence[RunStatus] = ("ended", "interrupted", "running")


async def _run_write(
    store: ManagedRunStoreShape, id: str, mark: str, scope: ScopeShape | None, variant: int
) -> None:
    state = replace(run_state(id, 1), agent=mark)
    record = RunRecord(run_id=id, state=state, status="interrupted", version=0, journal=())
    _ok(f"create({id})", await store.create(record, scope=scope))
    taken = await store.acquire(id, 0, Lease(owner="o", expires_at=_FAR), 0, scope=scope)
    _ok(f"acquire({id})", "missing" if taken is None else taken[0])
    status = _RUN_STATUSES[variant % 3]
    update = RunWrite(
        status=status,
        state=state,
        entry=JournalEntry(key="k", outcome=Returned(value=mark)),
        expires_at=_FAR if status == "running" else None,
        end=StopEnd(stop_reason="end", output=mark) if status == "ended" else None,
    )
    _ok(f"write({id})", await store.write(id, "o", 1, update, scope=scope))


async def _run_read(store: ManagedRunStoreShape, id: str, scope: ScopeShape | None) -> object:
    return await store.load(id, scope=scope)


async def _run_claim(store: ManagedRunStoreShape, id: str, scope: ScopeShape | None) -> str:
    taken = await store.acquire(id, 0, Lease(owner="q", expires_at=1), 0, scope=scope)
    return "missing" if taken is None else taken[0]


def _run_calls(store: ManagedRunStoreShape, scope: ScopeShape) -> Sequence[_Call]:
    record = RunRecord(run_id="a", state=run_state("a", 1), status="running", version=0, journal=())
    lease = Lease(owner="o", expires_at=_FAR)
    return [
        lambda: store.create(record, scope=scope),
        lambda: store.load("a", scope=scope),
        lambda: store.acquire("a", 0, lease, 0, scope=scope),
        lambda: store.write("a", "o", 0, RunWrite(expires_at=_FAR), scope=scope),
    ]


_RUN_FIXTURE = _Fixture[ManagedRunStoreShape](
    write=_run_write,
    read=_run_read,
    calls=_run_calls,
    claim=_run_claim,
    statuses=_RUN_STATUSES,
)


def run_store_lifecycle_contract(
    make_store: Callable[[Clock], ManagedRunStoreShape | Awaitable[ManagedRunStoreShape]],
) -> list[ContractCase]:
    """Return the lifecycle cases of a managed run store.

    `make_store(clock)` returns a fresh, empty store whose `updated_at` reads `clock`; each case
    calls it once and moves the clock.
    """

    async def leased() -> None:
        store, clock = await _fresh(make_store)
        clock.at(100)
        lease = Lease(owner="o", expires_at=_FAR)
        record = RunRecord(
            run_id="b",
            state=run_state("b", 1),
            status="running",
            version=0,
            lease=lease,
            journal=(),
        )
        _ok("create(b)", await store.create(record))
        _same("delete(b)", await store.delete("b"), "ok")
        written = await store.write("b", "o", 0, RunWrite(expires_at=_FAR))
        _same("the holder's write", written, "lost")
        _same("acquire", await store.acquire("b", 0, lease, 200), None)

    async def statuses() -> None:
        store, clock = await _fresh(make_store)
        clock.at(100)
        for id, variant in [("e1", 0), ("i1", 1), ("r1", 2)]:
            await _run_write(store, id, id, None, variant)
        clock.at(300)
        await _run_write(store, "e3", "e3", None, 0)
        _same("prune", list(await store.prune({"before": 200})), ["e1"])
        interrupted = await store.prune({"before": 200, "status": ["interrupted"]})
        _same("prune of interrupted runs", list(interrupted), ["i1"])
        await store.prune({"before": _FAR, "status": ["ended", "interrupted"]})
        _same("ids left", await _ids(store), ["r1"])

    return [
        *_lifecycle_cases(make_store, _RUN_FIXTURE),
        ContractCase(
            name="delete: a run deleted under a live lease gives ok; its holder's write then gives"
            " lost, and acquire gives missing",
            run=leased,
        ),
        ContractCase(
            name="prune: deletes only records whose status is in `status` (default ended), never a"
            " running one",
            run=statuses,
        ),
    ]


async def _approval_write(
    store: ManagedApprovalStoreShape, id: str, mark: str, scope: ScopeShape | None, variant: int
) -> None:
    await store.save_run(id, replace(run_state(id, 1), agent=mark), scope=scope)
    run = await store.load_run(id, scope=scope)
    claim = await store.claim_run(id, -1 if run is None else run.version, scope=scope)
    _ok(f"claim_run({id})", "missing" if claim is None else claim.kind)
    for suffix in ["p", "a"]:
        record = replace(REQUEST, request_id=f"{id}/{suffix}", run_id=id, input=mark, expires_at=1)
        _ok(f"put({id}/{suffix})", (await store.put(record, scope=scope)).kind)
    update = ApprovalUpdate(status="approved", answered_by=mark)
    answered = await store.answer(f"{id}/a", 0, update, scope=scope)
    _ok(f"answer({id}/a)", "missing" if answered is None else answered.kind)


async def _approval_read(
    store: ManagedApprovalStoreShape, id: str, scope: ScopeShape | None
) -> object:
    for_run = sorted(await store.for_run(id, scope=scope), key=lambda record: record.request_id)
    pending = [record for record in await store.pending_for(scope=scope) if record.run_id == id]
    return (
        await store.load_run(id, scope=scope),
        await store.get(f"{id}/p", scope=scope),
        await store.get(f"{id}/a", scope=scope),
        for_run,
        pending,
    )


async def _approval_claim(
    store: ManagedApprovalStoreShape, id: str, scope: ScopeShape | None
) -> str:
    claim = await store.claim_run(id, 1, scope=scope)
    return "missing" if claim is None else claim.kind


def _approval_calls(store: ManagedApprovalStoreShape, scope: ScopeShape) -> Sequence[_Call]:
    update = ApprovalUpdate(status="approved")
    return [
        lambda: store.save_run("a", run_state("a", 1), scope=scope),
        lambda: store.load_run("a", scope=scope),
        lambda: store.claim_run("a", 1, scope=scope),
        lambda: store.put(REQUEST, scope=scope),
        lambda: store.get(REQUEST.request_id, scope=scope),
        lambda: store.answer(REQUEST.request_id, 0, update, scope=scope),
        lambda: store.pending_for(scope=scope),
        lambda: store.for_run("a", scope=scope),
    ]


_APPROVAL_FIXTURE = _Fixture[ManagedApprovalStoreShape](
    write=_approval_write,
    read=_approval_read,
    calls=_approval_calls,
    claim=_approval_claim,
)


def approval_store_lifecycle_contract(
    make_store: Callable[[Clock], ManagedApprovalStoreShape | Awaitable[ManagedApprovalStoreShape]],
) -> list[ContractCase]:
    """Return the lifecycle cases of a managed approval store.

    Its unit is a run id: its stored run and every approval record of the run. `make_store(clock)`
    as for `run_store_lifecycle_contract`.
    """

    async def answerable() -> None:
        store, clock = await _fresh(make_store)
        clock.at(100)
        units = [
            ("x", "approved", 150, True),
            ("y", "pending", 150, True),
            ("z", "pending", 1_000, True),
            ("w", "approved", 150, False),
        ]
        for run_id, status, expires_at, stored in units:
            if stored:
                await store.save_run(run_id, run_state(run_id, 1))
            record = replace(
                REQUEST,
                request_id=f"{run_id}/1",
                run_id=run_id,
                status="approved" if status == "approved" else "pending",
                expires_at=expires_at,
            )
            _ok(f"put({run_id}/1)", (await store.put(record)).kind)
        _same("pruned units", sorted(await store.prune({"before": 200})), ["x", "y"])
        _same("units left", await _ids(store), ["w", "z"])

    return [
        *_lifecycle_cases(make_store, _APPROVAL_FIXTURE),
        ContractCase(
            name="prune: a unit goes only when it holds a stored run and no pending request still"
            " answerable at `before`",
            run=answerable,
        ),
    ]


async def _conversation_write(
    store: ManagedConversationStoreShape,
    id: str,
    mark: str,
    scope: ScopeShape | None,
    variant: int,
) -> None:
    exchange = ConversationExchange(run_id=f"{id}/1", input=mark, output=mark)
    await store.append(id, exchange, scope=scope)


async def _conversation_read(
    store: ManagedConversationStoreShape, id: str, scope: ScopeShape | None
) -> object:
    return list(await store.load(id, 10, scope=scope))


def _conversation_calls(store: ManagedConversationStoreShape, scope: ScopeShape) -> Sequence[_Call]:
    exchange = ConversationExchange(run_id="a/1", input="a", output="a")
    return [
        lambda: store.append("a", exchange, scope=scope),
        lambda: store.load("a", 10, scope=scope),
    ]


_CONVERSATION_FIXTURE = _Fixture[ManagedConversationStoreShape](
    write=_conversation_write, read=_conversation_read, calls=_conversation_calls
)


def conversation_store_lifecycle_contract(
    make_store: Callable[
        [Clock], ManagedConversationStoreShape | Awaitable[ManagedConversationStoreShape]
    ],
) -> list[ContractCase]:
    """Return the lifecycle cases of a managed conversation store, whose unit is a conversation.

    `make_store(clock)` as for `run_store_lifecycle_contract`.
    """

    async def append_after_delete() -> None:
        store, clock = await _fresh(make_store)
        clock.at(100)
        await _conversation_write(store, "c", "one", None, 0)
        await store.append("c", ConversationExchange(run_id="c/2", input="two", output="two"))
        await store.delete("c")
        exchange = ConversationExchange(run_id="c/3", input="three", output="three")
        await store.append("c", exchange)
        _same("load after delete and append", list(await store.load("c", 10)), [exchange])

    return [
        *_lifecycle_cases(make_store, _CONVERSATION_FIXTURE),
        ContractCase(
            name="delete: an append to a deleted conversation starts a conversation of one"
            " exchange",
            run=append_after_delete,
        ),
    ]
