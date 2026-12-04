# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What an approval store keeps for one approval request: the audit trail."""

from dataclasses import dataclass
from typing import Literal, TypeAlias

from .._domain.decision import Elicitation, OutcomeUnknown
from .._domain.json import UNSET, Absent, JsonObject, JsonValue, read, write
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
