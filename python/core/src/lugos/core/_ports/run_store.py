# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What a run store keeps for one durable run."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, Protocol, TypeAlias

from .._domain.json import JsonObject, JsonValue, read, write
from .._domain.outcomes import JournalEntry, RunEnd, Save
from .._domain.run_state import SerializedRunState

RunStatus: TypeAlias = Literal["running", "interrupted", "ended"]
"""Where a durable run stands."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Lease:
    """The right to execute a run and write its record; it has expired once `expires_at <= now`."""

    owner: str
    expires_at: int


@dataclass(frozen=True, slots=True, kw_only=True)
class RunRecord:
    """What a run store holds for one run. `version` is the fencing token, bumped by `acquire`."""

    run_id: str
    state: SerializedRunState
    status: RunStatus
    version: int
    journal: tuple[JournalEntry, ...]
    end: RunEnd | None = None
    lease: Lease | None = None


def run_record_to_json(record: RunRecord) -> JsonObject:
    """Return the reference's JSON form of a run record."""
    return write(RunRecord, record)


def run_record_from_json(value: JsonValue, where: str = "record") -> RunRecord:
    """Read a run record."""
    return read(RunRecord, value, where)


@dataclass(frozen=True, slots=True, kw_only=True)
class RunWrite:
    """One write to a run record under its lease.

    `entry` replaces the journal entry with the same key, or is added; `expires_at` is the renewed
    expiry, or None to release the lease.
    """

    expires_at: int | None
    state: SerializedRunState | None = None
    status: RunStatus | None = None
    end: RunEnd | None = None
    entry: JournalEntry | None = None


class RunStore(Protocol):
    """Keeps one record per run, implemented by an adapter (ADR 0008, section 1).

    Conflicts and lost leases are values, and the store never reads a clock. `create` stores a new
    record, or writes nothing and gives `conflict` when the run id exists. `acquire` succeeds only
    when `version` is current, the record is not `ended` and its lease is absent or expired at
    `now`: it increments `version`, sets the lease and the status `running`. `write` applies
    `update` only when the record is not `ended` and holds a lease of `owner` at `version`, else
    gives `lost`; it never changes `version`. Concurrent writes of distinct journal entries both
    persist; an `ended` record never changes.
    """

    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        """Store a new record."""
        ...

    async def load(self, run_id: str) -> RunRecord | None:
        """Return the run's record, or None."""
        ...

    async def acquire(
        self, run_id: str, version: int, lease: Lease, now: int
    ) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the run's lease; None when the run is missing, else the outcome and the record."""
        ...

    async def write(
        self, run_id: str, owner: str, version: int, update: RunWrite
    ) -> Literal["ok", "lost"]:
        """Apply `update` under the lease of `owner` at `version`."""
        ...


class SavePort(Protocol):
    """The port through which a durable run's shell executes its save points (ADR 0008, section 2).

    A run has at most one save in flight. A misused port answers `lost`; it never raises.
    """

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The journal the run starts with: empty for a new run, the record's for a resume."""
        ...

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Execute one save point."""
        ...
