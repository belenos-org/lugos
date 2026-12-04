# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What an approval store keeps for one approval request: the audit trail."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, Protocol, TypeAlias

from .._domain.decision import Elicitation, OutcomeUnknown
from .._domain.json import UNSET, Absent, JsonObject, JsonValue, read, write
from .._domain.run_state import SerializedRunState
from .._domain.tool_call import Effect

ApprovalStatus: TypeAlias = Literal["pending", "approved", "edited", "denied", "expired"]
"""`pending` moves to exactly one terminal status, which never changes."""

ApprovalAction: TypeAlias = Literal["accept", "decline", "cancel"]
"""MCP's answer to an elicitation."""


@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalRecord:
    """One approval request and its answer. Times are milliseconds from the run's clock.

    The tool call fields are None for a middleware interrupt, which has no tool call. `input`,
    `edited_input` and `content` are absent (`UNSET`) or any JSON value, `None` included. `reason`
    is the answer's; `request_reason` is the request's own. The store bumps `version` per answer.
    """

    request_id: str
    run_id: str
    assignees: tuple[str, ...]
    created_at: int
    expires_at: int
    status: ApprovalStatus
    version: int
    call_id: str | None = None
    tool_name: str | None = None
    input: JsonValue | Absent = UNSET
    effect: Effect | None = None
    answered_by: str | None = None
    answered_at: int | None = None
    reason: str | None = None
    request_reason: str | None = None
    edited_input: JsonValue | Absent = UNSET
    elicitation: Elicitation | None = None
    content: JsonValue | Absent = UNSET
    action: ApprovalAction | None = None
    outcome_unknown: OutcomeUnknown | None = None


def approval_record_to_json(record: ApprovalRecord) -> JsonObject:
    """Return the reference's JSON form of an approval record."""
    return write(ApprovalRecord, record)


def approval_record_from_json(value: JsonValue, where: str = "record") -> ApprovalRecord:
    """Read an approval record."""
    return read(ApprovalRecord, value, where)


@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalUpdate:
    """The answer fields an `answer` writes."""

    status: ApprovalStatus
    answered_by: str | None = None
    answered_at: int | None = None
    reason: str | None = None
    edited_input: JsonValue | Absent = UNSET
    content: JsonValue | Absent = UNSET
    action: ApprovalAction | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class StoredRun:
    """The latest state of a run, with its version and whether a resume claimed it."""

    state: SerializedRunState
    version: int
    claimed: bool


@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalWrite:
    """The outcome of `put` or `answer`: `conflict` carries the record the store holds."""

    kind: Literal["ok", "conflict"]
    record: ApprovalRecord


@dataclass(frozen=True, slots=True, kw_only=True)
class RunClaim:
    """The outcome of `claim_run`: `conflict` carries the run the store holds."""

    kind: Literal["ok", "conflict"]
    run: StoredRun


class ApprovalStore(Protocol):
    """Persists approval requests and the latest state of their runs, implemented by an adapter.

    Conflicts are values, never exceptions. `save_run` stores a new latest state with a new
    version, unclaimed. `claim_run` claims the run when `version` is current and unclaimed, else
    gives `conflict`; None for an unknown run. `put` gives `conflict` when the `request_id` exists,
    and never overwrites it. `answer` applies `update` and increments the version when `version` is
    current; None for an unknown `request_id`. `pending_for` lists stored `pending` records, by
    `created_at`, for one assignee or all.
    """

    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Store a new latest state of the run."""
        ...

    async def load_run(self, run_id: str) -> StoredRun | None:
        """Return the run's latest state, or None."""
        ...

    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim the run for a resume."""
        ...

    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store a new record."""
        ...

    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return the record of `request_id`, or None."""
        ...

    async def answer(
        self, request_id: str, version: int, update: ApprovalUpdate
    ) -> ApprovalWrite | None:
        """Apply an answer at `version`."""
        ...

    async def pending_for(self, assignee: str | None = None) -> Sequence[ApprovalRecord]:
        """List the pending records, for one assignee or all."""
        ...

    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """List the records of one run."""
        ...
