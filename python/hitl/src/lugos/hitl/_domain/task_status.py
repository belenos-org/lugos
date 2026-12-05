# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The run status derived from a run record and the time, and its MCP and A2A task states.

ADR 0008, section 7. Pure: no clock, no store.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final, Literal, TypeAlias

from lugos.core import (
    UNSET,
    Absent,
    ErrorEnd,
    JsonValue,
    LugosError,
    RunRecord,
    SerializableError,
    StopEnd,
    Unset,
    serializable_error_from_json,
    serializable_error_to_json,
)

JsonObject: TypeAlias = dict[str, JsonValue]

FinishedStopReason: TypeAlias = Literal["end", "max_steps", "budget", "aborted", "denied"]
"""The stop reason of a finished run: an interrupted run is not finished."""

McpTaskStatus: TypeAlias = Literal["working", "input_required", "completed", "cancelled", "failed"]
"""MCP Tasks' `TaskStatus` (extension `io.modelcontextprotocol/tasks`, 2026-07-28)."""

A2aTaskState: TypeAlias = Literal[
    "TASK_STATE_UNSPECIFIED",
    "TASK_STATE_SUBMITTED",
    "TASK_STATE_WORKING",
    "TASK_STATE_COMPLETED",
    "TASK_STATE_FAILED",
    "TASK_STATE_CANCELED",
    "TASK_STATE_INPUT_REQUIRED",
    "TASK_STATE_REJECTED",
    "TASK_STATE_AUTH_REQUIRED",
]
"""A2A 1.0.1's `TaskState`, in its JSON form (the enum name)."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Unfinished:
    """A run that has not finished: `running`, `stranded` or `interrupted`."""

    kind: Literal["running", "stranded", "interrupted"]


@dataclass(frozen=True, slots=True, kw_only=True)
class Finished:
    """A finished run, with the stop reason and output of its `RunEnd` (absent: `UNSET`)."""

    stop_reason: FinishedStopReason
    output: JsonValue | Absent = UNSET


@dataclass(frozen=True, slots=True, kw_only=True)
class Failed:
    """A failed run, with its error."""

    error: SerializableError


RunStatus: TypeAlias = Unfinished | Finished | Failed
"""A run's status, derived from its record and the time by `run_status`."""


def run_status(record: RunRecord, now: int) -> RunStatus:
    """Return the status of a run as its record reads at `now`.

    `running` while its lease is live, `stranded` once the lease is absent or `expires_at <= now`,
    `interrupted`, `finished` with the stop reason and output of its `RunEnd`, or `failed` with
    its error. An `ended` record without its `RunEnd` reads as failed.
    """
    if record.status == "running":
        live = record.lease is not None and now < record.lease.expires_at
        return Unfinished(kind="running" if live else "stranded")
    if record.status == "interrupted":
        return Unfinished(kind="interrupted")
    match record.end:
        case None:
            return Failed(error=_ENDLESS)
        case ErrorEnd(error=error):
            return Failed(error=error)
        case StopEnd(stop_reason="end" | "max_steps" | "budget" | "aborted" | "denied" as reason):
            return Finished(stop_reason=reason, output=record.end.output)
        case StopEnd():
            return Unfinished(kind="interrupted")


_ENDLESS = SerializableError(name="Error", message="The run record ended without its end.")

_TASK_STATES: Mapping[str, tuple[McpTaskStatus, A2aTaskState]] = {
    "running": ("working", "TASK_STATE_WORKING"),
    "stranded": ("working", "TASK_STATE_WORKING"),
    "interrupted": ("input_required", "TASK_STATE_INPUT_REQUIRED"),
    "end": ("completed", "TASK_STATE_COMPLETED"),
    "max_steps": ("completed", "TASK_STATE_FAILED"),
    "budget": ("completed", "TASK_STATE_FAILED"),
    "denied": ("completed", "TASK_STATE_REJECTED"),
    "aborted": ("cancelled", "TASK_STATE_CANCELED"),
    "failed": ("completed", "TASK_STATE_FAILED"),
}
"""ADR 0008, section 7: each run status's MCP `TaskStatus` and A2A `TaskState`, by its kind, or
its stop reason when finished."""


def _task_states(status: RunStatus) -> tuple[McpTaskStatus, A2aTaskState]:
    match status:
        case Unfinished(kind=kind):
            return _TASK_STATES[kind]
        case Finished(stop_reason=stop_reason):
            return _TASK_STATES[stop_reason]
        case Failed():
            return _TASK_STATES["failed"]


def mcp_task_status(status: RunStatus) -> McpTaskStatus:
    """Return the MCP `TaskStatus` of a run status.

    An ended run is `completed`, its result carrying any error, except an aborted one,
    `cancelled`; MCP's `failed` is for JSON-RPC errors and is never produced.
    """
    return _task_states(status)[0]


def a2a_task_state(status: RunStatus) -> A2aTaskState:
    """Return the A2A `TaskState` of a run status.

    `TASK_STATE_UNSPECIFIED`, `TASK_STATE_SUBMITTED` and `TASK_STATE_AUTH_REQUIRED` are never
    produced.
    """
    return _task_states(status)[1]


def run_status_to_json(status: RunStatus) -> JsonObject:
    """Return the reference's JSON form of a run status: `{ kind, ... }`, camelCase keys."""
    match status:
        case Unfinished(kind=kind):
            return {"kind": kind}
        case Finished(stop_reason=stop_reason, output=output):
            finished: JsonObject = {"kind": "finished", "stopReason": stop_reason}
            return finished if isinstance(output, Unset) else {**finished, "output": output}
        case Failed(error=error):
            return {"kind": "failed", "error": serializable_error_to_json(error)}


_KINDS: Final = ("running", "stranded", "interrupted")
_REASONS: Final = ("end", "max_steps", "budget", "aborted", "denied")


def run_status_from_json(value: JsonValue) -> RunStatus:
    """Read a run status; any other form raises `LugosError` with the code `wire_invalid`."""
    if isinstance(value, dict):
        kind = value.get("kind")
        keys = set(value)
        for unfinished in _KINDS:
            if kind == unfinished and keys == {"kind"}:
                return Unfinished(kind=unfinished)
        reason = value.get("stopReason")
        for stop_reason in _REASONS:
            if kind == "finished" and reason == stop_reason:
                if keys <= {"kind", "stopReason", "output"}:
                    return Finished(stop_reason=stop_reason, output=value.get("output", UNSET))
        if kind == "failed" and keys == {"kind", "error"}:
            return Failed(error=serializable_error_from_json(value["error"], "status.error"))
    raise LugosError("wire_invalid", f"status is not a run status: {value!r}")
