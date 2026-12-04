# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What a run store keeps for one durable run."""

from dataclasses import dataclass
from typing import Final, Literal, TypeAlias, get_args

from .._domain.json import (
    JsonObject,
    JsonValue,
    Reader,
    optional,
    put_some,
    read_choice,
    read_int,
    read_list,
    read_object,
    read_str,
)
from .._domain.outcomes import (
    JournalEntry,
    RunEnd,
    journal_entry_from_json,
    journal_entry_to_json,
    run_end_from_json,
    run_end_to_json,
)
from .._domain.run_state import SerializedRunState, run_state_from_json, run_state_to_json

RunStatus: TypeAlias = Literal["running", "interrupted", "ended"]
"""Where a durable run stands."""

RUN_STATUSES: Final[tuple[RunStatus, ...]] = get_args(RunStatus)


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
    value: JsonObject = {
        "runId": record.run_id,
        "state": run_state_to_json(record.state),
        "status": record.status,
        "version": record.version,
        "journal": [journal_entry_to_json(entry) for entry in record.journal],
    }
    put_some(value, "end", None if record.end is None else run_end_to_json(record.end))
    lease = record.lease
    put_some(
        value,
        "lease",
        None if lease is None else {"owner": lease.owner, "expiresAt": lease.expires_at},
    )
    return value


def run_record_from_json(value: JsonValue, where: str = "record") -> RunRecord:
    """Read a run record."""
    item = read_object(value, where)
    return RunRecord(
        run_id=read_str(item, "runId", where),
        state=run_state_from_json(item.get("state"), f"{where}.state"),
        status=read_choice(item.get("status"), RUN_STATUSES, f"{where}.status"),
        version=read_int(item, "version", where),
        journal=tuple(
            journal_entry_from_json(entry) for entry in read_list(item, "journal", where)
        ),
        end=optional(item, "end", where, _read_end),
        lease=optional(item, "lease", where, _read_lease),
    )


def _read_end(value: Reader, key: str, where: str) -> RunEnd:
    return run_end_from_json(value.get(key), f"{where}.{key}")


def _read_lease(value: Reader, key: str, where: str) -> Lease:
    item = read_object(value.get(key), f"{where}.{key}")
    return Lease(
        owner=read_str(item, "owner", where), expires_at=read_int(item, "expiresAt", where)
    )
