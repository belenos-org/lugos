# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The shapes of managed run and approval stores (ADR 0017, sections 2 to 5), declared structurally.

`lugos.testing` declares the same shapes, so that these stores fit its lifecycle contracts with no
dependency between the two distributions. Also the tenant tables, paging and validation that the
memory stores share.
"""

import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Generic, Literal, NotRequired, Protocol, TypeAlias, TypedDict, TypeVar

from lugos.core import (
    ApprovalRecord,
    ApprovalUpdate,
    ApprovalWrite,
    Clock,
    Lease,
    LugosConfigError,
    RunClaim,
    RunRecord,
    RunStatus,
    RunWrite,
    SerializedRunState,
    StoredRun,
)

from .._domain.slots import (
    ApprovalRecordOf,
    ApprovalWriteOf,
    RunClaimOf,
    RunRecordOf,
    RunWriteOf,
    StoredRunOf,
)

S = TypeVar("S")
A = TypeVar("A")
Record = TypeVar("Record")
Write_contra = TypeVar("Write_contra", contravariant=True)
State_contra = TypeVar("State_contra", contravariant=True)
Stored_co = TypeVar("Stored_co", covariant=True)
Claim_co = TypeVar("Claim_co", covariant=True)
Request = TypeVar("Request")
Written_co = TypeVar("Written_co", covariant=True)

LabelsShape: TypeAlias = Mapping[str, str]
"""A unit's labels: the caller's string metadata, never read by lugos."""


class ScopeShape(TypedDict, total=False):
    """A managed store method's scope: `tenant` partitions every method, absent included."""

    tenant: str
    labels: LabelsShape


class SummaryShape(TypedDict):
    """One listed unit: its id, last write time and labels, and a run's status."""

    id: str
    updated_at: int
    labels: LabelsShape
    status: NotRequired[RunStatus]


class ListQueryShape(TypedDict):
    """`list`'s query: an integer `limit` from 1 to 1,000, an opaque `cursor`, closed filters."""

    limit: int
    cursor: NotRequired[str]
    labels: NotRequired[Mapping[str, str]]
    updated_before: NotRequired[float]
    updated_after: NotRequired[float]
    status: NotRequired[Sequence[RunStatus]]


class PruneQueryShape(TypedDict):
    """`prune`'s query: units last written before a finite `before`, at most `limit` of them."""

    before: float
    limit: NotRequired[int]
    status: NotRequired[Sequence[Literal["ended", "interrupted"]]]


class PageShape(TypedDict):
    """One page of `list`: its summaries, and the cursor of the next page unless it is the last."""

    items: Sequence[SummaryShape]
    cursor: NotRequired[str]


class LifecycleShape(Protocol):
    """The lifecycle methods of a managed store."""

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Delete the unit `id`; `missing` when there is none."""
        ...

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Delete the units last written before `query["before"]`; return their ids."""
        ...

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """Return one page of summaries ordered by `(updated_at, id)`."""
        ...


class ManagedRunStoreBase(LifecycleShape, Protocol[Record, Write_contra]):
    """A managed run store: the `RunStore` port, each method under an optional scope.

    Generic over its record classes: `ManagedRunStoreShape` at the core's, `ManagedRunStoreOf[S]`
    at records whose state slot has the type `S`.
    """

    async def create(
        self, record: Record, *, scope: ScopeShape | None = None
    ) -> Literal["ok", "conflict"]:
        """Store a new record; `conflict` when its `run_id` exists."""
        ...

    async def load(self, run_id: str, *, scope: ScopeShape | None = None) -> Record | None:
        """Return the run's record, or None."""
        ...

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int, *, scope: ScopeShape | None = None
    ) -> tuple[Literal["ok", "conflict"], Record] | None:
        """Take the run's lease at `version`; None for an unknown run."""
        ...

    async def write(
        self,
        run_id: str,
        owner: str,
        version: int,
        update: Write_contra,
        *,
        scope: ScopeShape | None = None,
    ) -> Literal["ok", "lost"]:
        """Apply `update` under the lease of `owner` at `version`."""
        ...


ManagedRunStoreShape: TypeAlias = ManagedRunStoreBase[RunRecord, RunWrite]
"""A managed run store over the core's records: today's shape, which the memory store fits."""

ManagedRunStoreOf: TypeAlias = ManagedRunStoreBase[RunRecordOf[S], RunWriteOf[S]]
"""A managed run store whose state slot has the type `S` (`JsonValue` holds sealed states)."""


class ManagedApprovalStoreBase(
    LifecycleShape, Protocol[State_contra, Stored_co, Claim_co, Request, Written_co]
):
    """A managed approval store: the `ApprovalStore` port, each method under an optional scope.

    Its unit is a run id: the stored run and every approval record of the run. Generic over its
    state and record classes: `ManagedApprovalStoreShape` at the core's, and
    `ManagedApprovalStoreOf[S, A]` at state and ask slots of the types `S` and `A`.
    """

    async def save_run(
        self, run_id: str, state: State_contra, *, scope: ScopeShape | None = None
    ) -> None:
        """Store a new latest state of the run, unclaimed, with a new version."""
        ...

    async def load_run(self, run_id: str, *, scope: ScopeShape | None = None) -> Stored_co | None:
        """Return the run's latest state, or None."""
        ...

    async def claim_run(
        self, run_id: str, version: int, *, scope: ScopeShape | None = None
    ) -> Claim_co | None:
        """Claim the run when `version` is current and unclaimed; None for an unknown run."""
        ...

    async def put(self, record: Request, *, scope: ScopeShape | None = None) -> Written_co:
        """Store a new record; `conflict` with the stored one when its `request_id` exists."""
        ...

    async def get(self, request_id: str, *, scope: ScopeShape | None = None) -> Request | None:
        """Return the record of `request_id`, or None."""
        ...

    async def answer(
        self,
        request_id: str,
        version: int,
        update: ApprovalUpdate,
        *,
        scope: ScopeShape | None = None,
    ) -> Written_co | None:
        """Apply `update` when `version` is current; None for an unknown request."""
        ...

    async def pending_for(
        self, assignee: str | None = None, *, scope: ScopeShape | None = None
    ) -> Sequence[Request]:
        """List the pending records by `created_at`, for one assignee or all."""
        ...

    async def for_run(self, run_id: str, *, scope: ScopeShape | None = None) -> Sequence[Request]:
        """List the records of one run."""
        ...


ManagedApprovalStoreShape: TypeAlias = ManagedApprovalStoreBase[
    SerializedRunState, StoredRun, RunClaim, ApprovalRecord, ApprovalWrite
]
"""A managed approval store over the core's records: today's shape, which the memory store fits."""

ManagedApprovalStoreOf: TypeAlias = ManagedApprovalStoreBase[
    S, StoredRunOf[S], RunClaimOf[S], ApprovalRecordOf[A], ApprovalWriteOf[A]
]
"""A managed approval store whose state and ask slots have the types `S` and `A`."""


class _ZeroClock:
    def now(self) -> int:
        return 0


def zero_clock() -> Clock:
    """Return the clock of a store given none: it always reads 0."""
    return _ZeroClock()


def _fail(what: str) -> LugosConfigError:
    return LugosConfigError(f"memory store: {what}")


def stamp(time: object) -> int:
    """Return a time the clock read; one that is not an integer raises `LugosConfigError` (D-20)."""
    if not isinstance(time, int) or isinstance(time, bool):
        raise _fail("the clock gives integer milliseconds")
    return time


def tenant_of(scope: ScopeShape | None) -> str | None:
    """Return the tenant of a scope; the empty tenant raises `LugosConfigError`."""
    tenant = None if scope is None else scope.get("tenant")
    if tenant == "":
        raise _fail("the tenant is the empty string")
    return tenant


def _is_limit(limit: int) -> bool:
    return 1 <= limit <= 1_000


def check_prune(query: PruneQueryShape) -> None:
    """Raise `LugosConfigError` unless `before` is finite and `limit` from 1 to 1,000."""
    if not math.isfinite(query.get("before", math.nan)):
        raise _fail("prune needs a finite `before`")
    limit = query.get("limit")
    if limit is not None and not _is_limit(limit):
        raise _fail("`limit` is an integer from 1 to 1,000")


def _after(cursor: str | None) -> tuple[int, str] | None:
    """Read a cursor `updated_at:id`; its time must write back as it reads."""
    if cursor is None:
        return None
    at, colon, id = cursor.partition(":")
    try:
        time = int(at)
    except ValueError:
        time = None
    if not colon or time is None or str(time) != at:
        raise _fail("the cursor was not issued by this store")
    return time, id


def page(summaries: Sequence[SummaryShape], query: ListQueryShape) -> PageShape:
    """Return one page of `summaries` for `query`, ordered by `(updated_at, id)`.

    Raise `LugosConfigError` for an invalid limit, time filter or cursor.
    """
    limit = query["limit"]
    if not _is_limit(limit):
        raise _fail("`limit` is an integer from 1 to 1,000")
    before, after_time = query.get("updated_before"), query.get("updated_after")
    for time in (before, after_time):
        if time is not None and not math.isfinite(time):
            raise _fail("a time filter is not finite")
    after = _after(query.get("cursor"))
    labels = query.get("labels", {})
    status = query.get("status")
    kept = sorted(
        (
            item
            for item in summaries
            if all(item["labels"].get(key) == value for key, value in labels.items())
            and (before is None or item["updated_at"] < before)
            and (after_time is None or item["updated_at"] >= after_time)
            and (status is None or item.get("status") in status)
            and (after is None or (item["updated_at"], item["id"]) > after)
        ),
        key=lambda item: (item["updated_at"], item["id"]),
    )
    items = kept[:limit]
    if len(kept) > limit:
        last = items[-1]
        return {"items": items, "cursor": f"{last['updated_at']}:{last['id']}"}
    return {"items": items}


V = TypeVar("V")


@dataclass(frozen=True, slots=True, kw_only=True)
class Row(Generic[V]):
    """What a memory store keeps beside a value: its tenant, labels and last write time."""

    id: str
    value: V
    tenant: str | None = None
    labels: LabelsShape
    updated_at: int


class Table(Generic[V]):
    """Values by tenant and id, each stamped with the clock on every write, in first-write order."""

    def __init__(self, clock: Clock, rows: Iterable[Row[V]] = ()) -> None:
        """Hold `rows`."""
        self._clock = clock
        self._held: dict[tuple[str | None, str], Row[V]] = {(r.tenant, r.id): r for r in rows}

    def get(self, id: str, scope: ScopeShape | None) -> V | None:
        """Return the value of `id` under the scope's tenant, or None."""
        row = self._held.get((tenant_of(scope), id))
        return None if row is None else row.value

    def set(self, id: str, value: V, scope: ScopeShape | None) -> None:
        """Write `value`; a new row takes the scope's labels, a written one keeps its own."""
        tenant, updated_at = tenant_of(scope), stamp(self._clock.now())
        held = self._held.get((tenant, id))
        labels = dict((scope or {}).get("labels", {})) if held is None else held.labels
        row = Row(id=id, value=value, tenant=tenant, labels=labels, updated_at=updated_at)
        self._held[(tenant, id)] = row

    def delete(self, id: str, scope: ScopeShape | None) -> bool:
        """Delete `id` under the scope's tenant; whether it was there."""
        return self._held.pop((tenant_of(scope), id), None) is not None

    def rows(self, scope: ScopeShape | None) -> list[Row[V]]:
        """Return the rows of the scope's tenant."""
        tenant = tenant_of(scope)
        return [row for row in self._held.values() if row.tenant == tenant]

    def all(self) -> list[Row[V]]:
        """Return every row."""
        return list(self._held.values())
