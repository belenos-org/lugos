# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The reference in-memory RunStore (ADR 0008, section 1). Durable stores are the caller's."""

from dataclasses import replace
from typing import Literal

from lugos.core import Lease, RunRecord, RunWrite


class MemoryRunStore:
    """An in-memory `RunStore`, for tests and single-process applications.

    Each method reads, decides and writes without awaiting, so concurrent writes never lose one
    another. Records are frozen, so the store hands out the records it holds.
    """

    def __init__(self) -> None:
        """Start empty; use `memory_run_store`."""
        self._records: dict[str, RunRecord] = {}

    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        """Store a new record; `conflict` when its `run_id` exists."""
        if record.run_id in self._records:
            return "conflict"
        self._records[record.run_id] = record
        return "ok"

    async def load(self, run_id: str) -> RunRecord | None:
        """Return the run's record, or None."""
        return self._records.get(run_id)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the run's lease at `version` when it is free and the run has not ended.

        The version increments, and the status becomes `running`; None for an unknown run.
        """
        record = self._records.get(run_id)
        if record is None:
            return None
        held = record.lease is not None and now < record.lease.expires_at
        if record.version != version or record.status == "ended" or held:
            return ("conflict", record)
        acquired = replace(record, version=version + 1, lease=lease, status="running")
        self._records[run_id] = acquired
        return ("ok", acquired)

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        """Apply `update` under the lease of `owner` at `version`, unless the run has ended.

        A journal entry replaces the one with the same key, or is added; the lease is renewed,
        or released when `expires_at` is None.
        """
        record = self._records.get(run_id)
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
        self._records[run_id] = replace(
            record,
            state=record.state if update.state is None else update.state,
            status=record.status if update.status is None else update.status,
            end=record.end if update.end is None else update.end,
            journal=journal,
            lease=None if expires_at is None else Lease(owner=owner, expires_at=expires_at),
        )
        return "ok"


def memory_run_store() -> MemoryRunStore:
    """Return an empty in-memory `RunStore`, for tests and single-process applications."""
    return MemoryRunStore()
