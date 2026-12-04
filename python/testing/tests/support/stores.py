# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Stores written for the tests of the contract suites, and planted stores that each break one rule.

`MapRunStore` follows every rule of the run store port (ADR 0008, section 1), and
`MemoryConversationStore` every rule of the conversation store port, standing in for the
reference's `memoryConversationStore`, which belongs to the second wave.
"""

import asyncio
from collections.abc import Callable, MutableMapping, Sequence
from dataclasses import replace
from typing import Literal

from lugos.core import (
    ConversationExchange,
    JournalEntry,
    Lease,
    RunRecord,
    RunWrite,
    run_record_from_json,
    run_record_to_json,
)


def copy(record: RunRecord) -> RunRecord:
    """Return a deep copy of a record, through its JSON form."""
    return run_record_from_json(run_record_to_json(record))


class MapRunStore:
    """A run store over a dict; it copies what it stores and what it returns."""

    def __init__(self) -> None:
        """Start empty."""
        self.records: MutableMapping[str, RunRecord] = {}

    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        """Store a new record."""
        if record.run_id in self.records:
            return "conflict"
        self.records[record.run_id] = copy(record)
        return "ok"

    async def load(self, run_id: str) -> RunRecord | None:
        """Return the run's record, or None."""
        record = self.records.get(run_id)
        return None if record is None else copy(record)

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the run's lease when it is free: a lease is free once `expires_at <= now`."""
        record = self.records.get(run_id)
        if record is None:
            return None
        free = record.lease is None or record.lease.expires_at <= now
        if record.version != version or record.status == "ended" or not free:
            return ("conflict", copy(record))
        acquired = replace(record, version=version + 1, lease=lease, status="running")
        self.records[run_id] = copy(acquired)
        return ("ok", copy(acquired))

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        """Apply `update`: only the current owner, at the current version, of a run not ended."""
        record = self.records.get(run_id)
        if record is None or record.lease is None or record.lease.owner != owner:
            return "lost"
        if record.version != version or record.status == "ended":
            return "lost"
        entry = update.entry
        journal = (
            record.journal
            if entry is None
            else (*(held for held in record.journal if held.key != entry.key), entry)
        )
        expires_at = update.expires_at
        self.records[run_id] = copy(
            replace(
                record,
                state=record.state if update.state is None else update.state,
                status=record.status if update.status is None else update.status,
                end=record.end if update.end is None else update.end,
                journal=journal,
                lease=None if expires_at is None else Lease(owner=owner, expires_at=expires_at),
            )
        )
        return "ok"


class _CreateOverwrites(MapRunStore):
    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        self.records[record.run_id] = copy(record)
        return "ok"


class _AcquireIgnoresLiveLease(MapRunStore):
    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        return await super().acquire(run_id, version, lease, 2**62)


class _AcquireIgnoresStaleVersion(MapRunStore):
    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        record = self.records.get(run_id)
        current = 0 if record is None else record.version
        return await super().acquire(run_id, current, lease, now)


class _AcquireEnded(MapRunStore):
    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        record = self.records.get(run_id)
        if record is not None and record.status == "ended":
            self.records[run_id] = replace(record, status="interrupted")
        return await super().acquire(run_id, version, lease, now)


class _AcquireKeepsVersion(MapRunStore):
    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        result = await super().acquire(run_id, version, lease, now)
        if result is None or result[0] != "ok":
            return result
        record = replace(result[1], version=version)
        self.records[run_id] = record
        return ("ok", record)


class _WriteIgnoresFencing(MapRunStore):
    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        record = self.records.get(run_id)
        held = owner if record is None or record.lease is None else record.lease.owner
        return await super().write(run_id, held, 0 if record is None else record.version, update)


class _WriteChangesEnded(MapRunStore):
    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        record = self.records.get(run_id)
        if record is not None and record.status == "ended":
            self.records[run_id] = replace(record, status="running")
        return await super().write(run_id, owner, version, update)


class _AppendsEntries(MapRunStore):
    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        result = await super().write(run_id, owner, version, replace(update, entry=None))
        record = self.records.get(run_id)
        if result == "ok" and update.entry is not None and record is not None:
            self.records[run_id] = replace(record, journal=(*record.journal, update.entry))
        return result


def _dropping(field: Literal["outcome", "attempt"]) -> type[MapRunStore]:
    class Dropping(MapRunStore):
        async def write(
            self, run_id: str, owner: str, version: int, update: RunWrite
        ) -> Literal["ok", "lost"]:
            entry = update.entry
            if entry is not None:
                kept: JournalEntry = (
                    replace(entry, outcome=None)
                    if field == "outcome"
                    else replace(entry, attempt=None)
                )
                update = replace(update, entry=kept)
            return await super().write(run_id, owner, version, update)

    return Dropping


class _ReadsModifiesWrites(MapRunStore):
    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        read = self.records.get(run_id)
        await asyncio.sleep(0)
        if read is not None:
            self.records[run_id] = read
        return await super().write(run_id, owner, version, update)


PLANTED_RUN_STORES: dict[str, Callable[[], MapRunStore]] = {
    "createOverwrites": _CreateOverwrites,
    "acquireIgnoresLiveLease": _AcquireIgnoresLiveLease,
    "acquireIgnoresStaleVersion": _AcquireIgnoresStaleVersion,
    "acquireEnded": _AcquireEnded,
    "acquireKeepsVersion": _AcquireKeepsVersion,
    "writeIgnoresFencing": _WriteIgnoresFencing,
    "writeChangesEnded": _WriteChangesEnded,
    "appendsEntries": _AppendsEntries,
    "dropsOutcome": _dropping("outcome"),
    "dropsAttempt": _dropping("attempt"),
    "readsModifiesWrites": _ReadsModifiesWrites,
}
"""Planted run stores by the rule they break, as FR-RS1 lists them."""


class MemoryConversationStore:
    """A conversation store over a dict: one exchange per run, the first one kept."""

    def __init__(self) -> None:
        """Start empty."""
        self.conversations: dict[str, list[ConversationExchange]] = {}

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the conversation's last `last` exchanges, in append order."""
        return list(self.conversations.get(conversation_id, []))[-last:]

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append one exchange, unless the conversation holds its run already."""
        held = self.conversations.setdefault(conversation_id, [])
        if all(stored.run_id != exchange.run_id for stored in held):
            held.append(exchange)
