# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The SavePort of a durable run over a RunStore (ADR 0008, sections 2 and 3).

The created save creates the record under a lease; every later save writes under it and renews
it.
"""

from collections.abc import Sequence
from typing import Literal

from lugos.core import (
    Clock,
    JournalEntry,
    Lease,
    LugosConfigError,
    RunRecord,
    RunStore,
    RunWrite,
    Save,
    SaveEnd,
    SaveEntry,
)


def now_of(clock: Clock) -> int:
    """Return the time `clock` reads; one that is not an integer raises `LugosConfigError`.

    Request records and leases hold integer milliseconds (D-20), so a float clock, such as
    `time.time() * 1000`, is refused before anything is written.
    """
    return _milliseconds(clock.now())


def _milliseconds(time: object) -> int:
    if not isinstance(time, int) or isinstance(time, bool):
        raise LugosConfigError("approvals: the clock gives integer milliseconds")
    return time


class LeasedPort:
    """The port of a run held under a lease, by `owner` at `version`.

    A new run's port (no `run_id`) takes its run from its created save; a resumed run's port
    refuses a created save. A misused port answers `lost`.
    """

    def __init__(
        self,
        store: RunStore,
        lease_ms: int,
        clock: Clock,
        owner: str,
        version: int,
        journal: Sequence[JournalEntry],
        run_id: str | None = None,
    ) -> None:
        """Hold the lease of `owner` at `version`."""
        self._store = store
        self._lease_ms = lease_ms
        self._clock = clock
        self._owner = owner
        self._version = version
        self._journal = tuple(journal)
        self._run_id = run_id

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The journal the run starts with: empty for a new run, the record's for a resume."""
        return self._journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Execute one save point under the lease, renewing it or releasing it."""
        expires_at = now_of(self._clock) + self._lease_ms
        if isinstance(save, SaveEntry) or save.point != "created":
            if self._run_id is None:
                return "lost"
            write = _write_of(save, expires_at)
            return await self._store.write(self._run_id, self._owner, self._version, write)
        if self._run_id is not None:
            return "lost"
        self._run_id = save.state.run_id
        record = RunRecord(
            run_id=self._run_id,
            state=save.state,
            status="running",
            version=self._version,
            lease=Lease(owner=self._owner, expires_at=expires_at),
            journal=(),
        )
        return "ok" if await self._store.create(record) == "ok" else "lost"


def _write_of(save: Save, expires_at: int) -> RunWrite:
    """Return the write of a save: interrupt and end saves release the lease, others renew it."""
    if isinstance(save, SaveEntry):
        return RunWrite(entry=save.entry, expires_at=expires_at)
    if isinstance(save, SaveEnd):
        return RunWrite(state=save.state, status="ended", end=save.end, expires_at=None)
    if save.point == "interrupt":
        return RunWrite(state=save.state, status="interrupted", expires_at=None)
    return RunWrite(state=save.state, expires_at=expires_at)
