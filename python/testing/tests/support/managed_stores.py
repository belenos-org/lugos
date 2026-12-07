# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Reference managed run and approval stores, for the lifecycle contract tests.

The reference's `packages/testing/test/contracts/support/managed-stores.ts`: per-tenant tables of
values and of their metadata, stamped with the clock, following every rule of the ports and of ADR
0017. `lugos.hitl` runs the same contracts against its memory stores.
"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Generic, Literal, TypeVar

from lugos.core import (
    ApprovalRecord,
    ApprovalUpdate,
    ApprovalWrite,
    Clock,
    JsonValue,
    Lease,
    RunClaim,
    RunRecord,
    RunStatus,
    RunWrite,
    SerializedRunState,
    StoredRun,
)
from lugos.testing import (
    ApprovalRecordOf,
    ApprovalWriteOf,
    ListQueryShape,
    PageShape,
    PruneQueryShape,
    RunClaimOf,
    RunRecordOf,
    RunWriteOf,
    ScopeShape,
    StoredRunOf,
    SummaryShape,
)
from lugos.testing._managed import check_prune, page, tenant_of

Value = TypeVar("Value")
State = TypeVar("State")
Record = TypeVar("Record", bound=RunRecordOf[object])
Write = TypeVar("Write", bound=RunWriteOf[object])
Stored = TypeVar("Stored", bound=StoredRunOf[object])
Claim = TypeVar("Claim")
Request = TypeVar("Request", bound=ApprovalRecordOf[object])
Written = TypeVar("Written")


@dataclass
class _Table(Generic[Value]):
    values: dict[str, Value] = field(default_factory=lambda: {})
    meta: dict[str, tuple[int, Mapping[str, str]]] = field(default_factory=lambda: {})


class _Tables(Generic[Value]):
    """Per-tenant tables of values and of their metadata, stamped with `clock`."""

    def __init__(self, clock: Clock) -> None:
        self._clock = clock
        self._tenants: dict[str | None, _Table[Value]] = {}

    def of(self, scope: ScopeShape | None) -> _Table[Value]:
        return self._tenants.setdefault(tenant_of(scope), _Table())

    def stamp(self, id: str, scope: ScopeShape | None) -> None:
        meta = self.of(scope).meta
        held = meta.get(id)
        labels = dict((scope or {}).get("labels", {})) if held is None else held[1]
        meta[id] = (self._clock.now(), labels)

    def summaries(
        self, scope: ScopeShape | None, status: Callable[[str], RunStatus] | None = None
    ) -> list[SummaryShape]:
        summaries: list[SummaryShape] = []
        for id, (updated_at, labels) in self.of(scope).meta.items():
            summary: SummaryShape = {"id": id, "updated_at": updated_at, "labels": labels}
            if status is not None:
                summary["status"] = status(id)
            summaries.append(summary)
        return summaries


class ReferenceManagedRunStoreOf(Generic[Record, Write]):
    """A managed run store following every rule of the port and of ADR 0017, any state slot."""

    def __init__(self, clock: Clock) -> None:
        """Start empty."""
        self._tables = _Tables[Record](clock)

    def _status(self, scope: ScopeShape | None) -> Callable[[str], RunStatus]:
        values = self._tables.of(scope).values
        return lambda id: values[id].status if id in values else "running"

    async def create(
        self, record: Record, *, scope: ScopeShape | None = None
    ) -> Literal["ok", "conflict"]:
        """Store a new record."""
        values = self._tables.of(scope).values
        if record.run_id in values:
            return "conflict"
        values[record.run_id] = record
        self._tables.stamp(record.run_id, scope)
        return "ok"

    async def load(self, run_id: str, *, scope: ScopeShape | None = None) -> Record | None:
        """Return the record."""
        return self._tables.of(scope).values.get(run_id)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int, *, scope: ScopeShape | None = None
    ) -> tuple[Literal["ok", "conflict"], Record] | None:
        """Take the lease."""
        values = self._tables.of(scope).values
        record = values.get(run_id)
        if record is None:
            return None
        held = record.lease is not None and now < record.lease.expires_at
        if record.version != version or record.status == "ended" or held:
            return ("conflict", record)
        acquired = replace(record, version=version + 1, lease=lease, status="running")
        values[run_id] = acquired
        self._tables.stamp(run_id, scope)
        return ("ok", acquired)

    async def write(
        self,
        run_id: str,
        owner: str,
        version: int,
        update: Write,
        *,
        scope: ScopeShape | None = None,
    ) -> Literal["ok", "lost"]:
        """Write under the lease."""
        values = self._tables.of(scope).values
        record = values.get(run_id)
        if record is None or record.status == "ended" or record.lease is None:
            return "lost"
        if record.lease.owner != owner or record.version != version:
            return "lost"
        entry = update.entry
        journal = (
            record.journal
            if entry is None
            else (*(held for held in record.journal if held.key != entry.key), entry)
        )
        values[run_id] = replace(
            record,
            state=record.state if update.state is None else update.state,
            status=record.status if update.status is None else update.status,
            end=record.end if update.end is None else update.end,
            journal=journal,
            lease=None
            if update.expires_at is None
            else Lease(owner=owner, expires_at=update.expires_at),
        )
        self._tables.stamp(run_id, scope)
        return "ok"

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Delete the record."""
        table = self._tables.of(scope)
        table.meta.pop(id, None)
        return "missing" if table.values.pop(id, None) is None else "ok"

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Delete the old records whose status is kept."""
        check_prune(query)
        kept = query.get("status", ["ended"])
        old = [
            item["id"]
            for item in self._tables.summaries(scope, self._status(scope))
            if item["updated_at"] < query["before"]
            and item.get("status") != "running"
            and item.get("status") in kept
        ]
        deleted = old[: query.get("limit", len(old))]
        for id in deleted:
            await self.delete(id, scope=scope)
        return deleted

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """List the records."""
        return page(self._tables.summaries(scope, self._status(scope)), query)


class ReferenceManagedApprovalStoreOf(Generic[State, Stored, Claim, Request, Written]):
    """A managed approval store following every rule of the port and of ADR 0017, any slot.

    A subclass builds its stored runs, claims and writes.
    """

    def __init__(self, clock: Clock) -> None:
        """Start empty."""
        self._runs = _Tables[Stored](clock)
        self._records = _Tables[Request](clock)

    def stored(self, state: State, version: int) -> Stored:
        """Return an unclaimed stored run."""
        raise NotImplementedError

    def claim(self, kind: Literal["ok", "conflict"], run: Stored) -> Claim:
        """Return a claim."""
        raise NotImplementedError

    def written(self, kind: Literal["ok", "conflict"], record: Request) -> Written:
        """Return a write."""
        raise NotImplementedError

    def _for_run(self, run_id: str, scope: ScopeShape | None) -> list[Request]:
        values = self._records.of(scope).values.values()
        return [record for record in values if record.run_id == run_id]

    async def save_run(self, run_id: str, state: State, *, scope: ScopeShape | None = None) -> None:
        """Save a new version."""
        values = self._runs.of(scope).values
        held = values.get(run_id)
        values[run_id] = self.stored(state, (0 if held is None else held.version) + 1)
        self._runs.stamp(run_id, scope)

    async def load_run(self, run_id: str, *, scope: ScopeShape | None = None) -> Stored | None:
        """Return the stored run."""
        return self._runs.of(scope).values.get(run_id)

    async def claim_run(
        self, run_id: str, version: int, *, scope: ScopeShape | None = None
    ) -> Claim | None:
        """Claim the run."""
        values = self._runs.of(scope).values
        run = values.get(run_id)
        if run is None:
            return None
        if run.claimed or run.version != version:
            return self.claim("conflict", run)
        claimed = replace(run, claimed=True)
        values[run_id] = claimed
        self._runs.stamp(run_id, scope)
        return self.claim("ok", claimed)

    async def put(self, record: Request, *, scope: ScopeShape | None = None) -> Written:
        """Store a new record."""
        values = self._records.of(scope).values
        stored = values.get(record.request_id)
        if stored is not None:
            return self.written("conflict", stored)
        values[record.request_id] = record
        self._records.stamp(record.request_id, scope)
        return self.written("ok", record)

    async def get(self, request_id: str, *, scope: ScopeShape | None = None) -> Request | None:
        """Return the record."""
        return self._records.of(scope).values.get(request_id)

    async def answer(
        self,
        request_id: str,
        version: int,
        update: ApprovalUpdate,
        *,
        scope: ScopeShape | None = None,
    ) -> Written | None:
        """Answer the record."""
        values = self._records.of(scope).values
        stored = values.get(request_id)
        if stored is None:
            return None
        if stored.version != version:
            return self.written("conflict", stored)
        record = replace(
            stored,
            status=update.status,
            answered_by=update.answered_by,
            answered_at=update.answered_at,
            reason=update.reason,
            edited_input=update.edited_input,
            content=update.content,
            action=update.action,
            version=version + 1,
        )
        values[request_id] = record
        self._records.stamp(request_id, scope)
        return self.written("ok", record)

    async def pending_for(
        self, assignee: str | None = None, *, scope: ScopeShape | None = None
    ) -> Sequence[Request]:
        """List the pending records."""
        pending = [
            record
            for record in self._records.of(scope).values.values()
            if record.status == "pending" and (assignee is None or assignee in record.assignees)
        ]
        return sorted(pending, key=lambda record: record.created_at)

    async def for_run(self, run_id: str, *, scope: ScopeShape | None = None) -> Sequence[Request]:
        """List the records of the run."""
        return self._for_run(run_id, scope)

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Delete the unit of a run id."""
        runs, records = self._runs.of(scope), self._records.of(scope)
        parts = self._for_run(id, scope)
        held = runs.values.pop(id, None) is not None or len(parts) > 0
        runs.meta.pop(id, None)
        for record in parts:
            del records.values[record.request_id]
            del records.meta[record.request_id]
        return "ok" if held else "missing"

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Delete the old units with a stored run and no answerable request."""
        check_prune(query)
        before = query["before"]
        units = (await self.list({"limit": 1_000}, scope=scope))["items"]
        old = [
            unit["id"]
            for unit in units
            if unit["updated_at"] < before
            and unit["id"] in self._runs.of(scope).values
            and not any(
                record.status == "pending" and record.expires_at > before
                for record in self._for_run(unit["id"], scope)
            )
        ]
        deleted = old[: query.get("limit", len(old))]
        for id in deleted:
            await self.delete(id, scope=scope)
        return deleted

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """List the units."""
        units = {item["id"]: item for item in self._runs.summaries(scope)}
        values = self._records.of(scope).values
        for item in self._records.summaries(scope):
            run_id = values[item["id"]].run_id
            unit = units.get(run_id)
            if unit is None or unit["updated_at"] < item["updated_at"]:
                labels = item["labels"] if unit is None else unit["labels"]
                units[run_id] = {"id": run_id, "updated_at": item["updated_at"], "labels": labels}
        return page(list(units.values()), query)


class ReferenceManagedRunStore(ReferenceManagedRunStoreOf[RunRecord, RunWrite]):
    """The reference managed run store over the core's records."""


class ReferenceManagedApprovalStore(
    ReferenceManagedApprovalStoreOf[
        SerializedRunState, StoredRun, RunClaim, ApprovalRecord, ApprovalWrite
    ]
):
    """The reference managed approval store over the core's records."""

    def stored(self, state: SerializedRunState, version: int) -> StoredRun:
        """Return an unclaimed stored run."""
        return StoredRun(state=state, version=version, claimed=False)

    def claim(self, kind: Literal["ok", "conflict"], run: StoredRun) -> RunClaim:
        """Return a claim."""
        return RunClaim(kind=kind, run=run)

    def written(self, kind: Literal["ok", "conflict"], record: ApprovalRecord) -> ApprovalWrite:
        """Return a write."""
        return ApprovalWrite(kind=kind, record=record)


@dataclass(frozen=True, slots=True, kw_only=True)
class _Stored(Generic[State]):
    state: State
    version: int
    claimed: bool


@dataclass(frozen=True, slots=True, kw_only=True)
class _Claim(Generic[State]):
    kind: Literal["ok", "conflict"]
    run: StoredRunOf[State]


@dataclass(frozen=True, slots=True, kw_only=True)
class _Written(Generic[State]):
    kind: Literal["ok", "conflict"]
    record: ApprovalRecordOf[State]


def opaque_runs() -> ReferenceManagedRunStoreOf[RunRecordOf[JsonValue], RunWriteOf[JsonValue]]:
    """Return a reference managed run store with a `JsonValue` state slot, on a clock at 0."""
    return ReferenceManagedRunStoreOf(_Zero())


class OpaqueApprovals(
    ReferenceManagedApprovalStoreOf[
        JsonValue,
        StoredRunOf[JsonValue],
        RunClaimOf[JsonValue],
        ApprovalRecordOf[JsonValue],
        ApprovalWriteOf[JsonValue],
    ]
):
    """The reference managed approval store with `JsonValue` state and ask slots."""

    def __init__(self) -> None:
        """Start empty, on a clock at 0."""
        super().__init__(_Zero())

    def stored(self, state: JsonValue, version: int) -> StoredRunOf[JsonValue]:
        """Return an unclaimed stored run."""
        return _Stored(state=state, version=version, claimed=False)

    def claim(
        self, kind: Literal["ok", "conflict"], run: StoredRunOf[JsonValue]
    ) -> RunClaimOf[JsonValue]:
        """Return a claim."""
        return _Claim(kind=kind, run=run)

    def written(
        self, kind: Literal["ok", "conflict"], record: ApprovalRecordOf[JsonValue]
    ) -> ApprovalWriteOf[JsonValue]:
        """Return a write."""
        return _Written(kind=kind, record=record)


class _Zero:
    def now(self) -> int:
        return 0
