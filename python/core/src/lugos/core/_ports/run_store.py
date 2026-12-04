# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What a run store keeps for one durable run."""

from dataclasses import dataclass
from typing import Literal, TypeAlias

from .._domain.json import JsonObject, JsonValue, read, write
from .._domain.outcomes import JournalEntry, RunEnd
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
