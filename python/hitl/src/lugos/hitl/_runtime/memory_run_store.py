# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The reference in-memory RunStore (ADR 0008, section 1), managed (ADR 0017, section 5).

Durable stores are the caller's adapters.
"""

from collections.abc import Sequence
from dataclasses import replace
from typing import Generic, Literal, TypeVar, overload

from lugos.core import Clock, JsonValue, Lease, RunRecord, RunWrite

from .._domain.slots import RunRecordOf, RunWriteOf
from .managed import (
    ListQueryShape,
    ManagedRunStoreOf,
    PageShape,
    PruneQueryShape,
    ScopeShape,
    SummaryShape,
    Table,
    check_prune,
    page,
    zero_clock,
)

Record = TypeVar("Record", bound=RunRecordOf[object])
Write = TypeVar("Write", bound=RunWriteOf[object])


class MemoryRunStoreOf(Generic[Record, Write]):
    """An in-memory run store over the record classes `Record` and `Write`; see `MemoryRunStore`.

    It copies a record with `dataclasses.replace`, so it keeps whatever its state slot holds.
    """

    def __init__(self, clock: Clock) -> None:
        """Start empty; use `memory_run_store`."""
        self._records = Table[Record](clock)

    def _summaries(self, scope: ScopeShape | None) -> list[SummaryShape]:
        return [
            {
                "id": row.id,
                "updated_at": row.updated_at,
                "labels": row.labels,
                "status": row.value.status,
            }
            for row in self._records.rows(scope)
        ]

    async def create(
        self, record: Record, *, scope: ScopeShape | None = None
    ) -> Literal["ok", "conflict"]:
        """Store a new record; `conflict` when its `run_id` exists."""
        if self._records.get(record.run_id, scope) is not None:
            return "conflict"
        self._records.set(record.run_id, record, scope)
        return "ok"

    async def load(self, run_id: str, *, scope: ScopeShape | None = None) -> Record | None:
        """Return the run's record, or None."""
        return self._records.get(run_id, scope)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int, *, scope: ScopeShape | None = None
    ) -> tuple[Literal["ok", "conflict"], Record] | None:
        """Take the run's lease at `version` when it is free and the run has not ended.

        The version increments, and the status becomes `running`; None for an unknown run.
        """
        record = self._records.get(run_id, scope)
        if record is None:
            return None
        held = record.lease is not None and now < record.lease.expires_at
        if record.version != version or record.status == "ended" or held:
            return ("conflict", record)
        acquired = replace(record, version=version + 1, lease=lease, status="running")
        self._records.set(run_id, acquired, scope)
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
        """Apply `update` under the lease of `owner` at `version`, unless the run has ended.

        A journal entry replaces the one with the same key, or is added; the lease is renewed,
        or released when `expires_at` is None.
        """
        record = self._records.get(run_id, scope)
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
        expires_at = update.expires_at
        written = replace(
            record,
            state=record.state if update.state is None else update.state,
            status=record.status if update.status is None else update.status,
            end=record.end if update.end is None else update.end,
            journal=journal,
            lease=None if expires_at is None else Lease(owner=owner, expires_at=expires_at),
        )
        self._records.set(run_id, written, scope)
        return "ok"

    async def delete(self, id: str, *, scope: ScopeShape | None = None) -> Literal["ok", "missing"]:
        """Delete the run's record, even under a live lease; `missing` when there is none."""
        return "ok" if self._records.delete(id, scope) else "missing"

    async def prune(
        self, query: PruneQueryShape, *, scope: ScopeShape | None = None
    ) -> Sequence[str]:
        """Delete the records last written before `before` whose status is in `status`.

        `status` is `ended` by default; a running record is never deleted. At most `limit`
        records go; return their ids. Raise `LugosConfigError` for an invalid query.
        """
        check_prune(query)
        kept = query.get("status", ["ended"])
        old = [
            item["id"]
            for item in self._summaries(scope)
            if item["updated_at"] < query["before"]
            and item.get("status") != "running"
            and item.get("status") in kept
        ]
        deleted = old[: query.get("limit", len(old))]
        for id in deleted:
            self._records.delete(id, scope)
        return deleted

    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = None) -> PageShape:
        """Return one page of run summaries, ordered by `(updated_at, id)`.

        Raise `LugosConfigError` for an invalid limit, cursor or time filter.
        """
        return page(self._summaries(scope), query)


class MemoryRunStore(MemoryRunStoreOf[RunRecord, RunWrite]):
    """An in-memory `RunStore`, for tests and single-process applications.

    Each method reads, decides and writes without awaiting, so concurrent writes never lose one
    another. Records are frozen, so the store hands out the records it holds. Every method takes
    a keyword `scope` whose tenant is a partition of its own; every write stamps the record's
    `updated_at` with the store's clock.
    """


@overload
def memory_run_store(
    clock: Clock | None = None, *, opaque: Literal[False] = False
) -> MemoryRunStore: ...
@overload
def memory_run_store(
    clock: Clock | None = None, *, opaque: Literal[True]
) -> ManagedRunStoreOf[JsonValue]: ...
def memory_run_store(
    clock: Clock | None = None, *, opaque: bool = False
) -> MemoryRunStore | ManagedRunStoreOf[JsonValue]:
    """Return an empty in-memory `RunStore`, for tests and single-process applications.

    It is also a managed store (ADR 0017): every method takes a keyword `scope` whose tenant is a
    partition of its own, the unscoped one included; each write stamps the record's `updated_at`
    with `clock` (0 when no clock is given); `delete`, `prune` and `list` act on records. With
    `opaque=True` its state slot is `JsonValue`, as an encrypting wrapper's inner store needs.
    """
    held = zero_clock() if clock is None else clock
    if opaque:
        return MemoryRunStoreOf[RunRecordOf[JsonValue], RunWriteOf[JsonValue]](held)
    return MemoryRunStore(held)
