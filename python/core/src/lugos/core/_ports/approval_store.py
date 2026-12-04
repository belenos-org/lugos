# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What an approval store keeps for one approval request: the audit trail."""

from dataclasses import dataclass
from typing import Final, Literal, TypeAlias, get_args

from .._domain.decision import (
    Elicitation,
    OutcomeUnknown,
    elicitation_to_json,
    read_effect,
    read_elicitation,
    read_outcome_unknown,
)
from .._domain.json import (
    UNSET,
    Absent,
    JsonObject,
    JsonValue,
    Reader,
    optional,
    put,
    put_some,
    read_choice,
    read_int,
    read_json,
    read_object,
    read_optional_int,
    read_optional_str,
    read_str,
    read_strings,
)
from .._domain.tool_call import Effect

ApprovalStatus: TypeAlias = Literal["pending", "approved", "edited", "denied", "expired"]
"""`pending` moves to exactly one terminal status, which never changes."""

APPROVAL_STATUSES: Final[tuple[ApprovalStatus, ...]] = get_args(ApprovalStatus)

ApprovalAction: TypeAlias = Literal["accept", "decline", "cancel"]
"""MCP's answer to an elicitation."""

APPROVAL_ACTIONS: Final[tuple[ApprovalAction, ...]] = get_args(ApprovalAction)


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
    value: JsonObject = {
        "requestId": record.request_id,
        "runId": record.run_id,
        "assignees": list(record.assignees),
        "createdAt": record.created_at,
        "expiresAt": record.expires_at,
        "status": record.status,
        "version": record.version,
    }
    put_some(value, "callId", record.call_id)
    put_some(value, "toolName", record.tool_name)
    put(value, "input", record.input)
    put_some(value, "effect", record.effect)
    put_some(value, "answeredBy", record.answered_by)
    put_some(value, "answeredAt", record.answered_at)
    put_some(value, "reason", record.reason)
    put_some(value, "requestReason", record.request_reason)
    put(value, "editedInput", record.edited_input)
    elicitation = record.elicitation
    put_some(
        value, "elicitation", None if elicitation is None else elicitation_to_json(elicitation)
    )
    put(value, "content", record.content)
    put_some(value, "action", record.action)
    unknown = record.outcome_unknown
    put_some(value, "outcomeUnknown", None if unknown is None else {"key": unknown.key})
    return value


def approval_record_from_json(value: JsonValue, where: str = "record") -> ApprovalRecord:
    """Read an approval record."""
    item = read_object(value, where)
    return ApprovalRecord(
        request_id=read_str(item, "requestId", where),
        run_id=read_str(item, "runId", where),
        assignees=read_strings(item, "assignees", where),
        created_at=read_int(item, "createdAt", where),
        expires_at=read_int(item, "expiresAt", where),
        status=read_choice(item.get("status"), APPROVAL_STATUSES, f"{where}.status"),
        version=read_int(item, "version", where),
        call_id=read_optional_str(item, "callId", where),
        tool_name=read_optional_str(item, "toolName", where),
        input=read_json(item, "input"),
        effect=optional(item, "effect", where, read_effect),
        answered_by=read_optional_str(item, "answeredBy", where),
        answered_at=read_optional_int(item, "answeredAt", where),
        reason=read_optional_str(item, "reason", where),
        request_reason=read_optional_str(item, "requestReason", where),
        edited_input=read_json(item, "editedInput"),
        elicitation=optional(item, "elicitation", where, read_elicitation),
        content=read_json(item, "content"),
        action=optional(item, "action", where, _read_action),
        outcome_unknown=optional(item, "outcomeUnknown", where, read_outcome_unknown),
    )


def _read_action(value: Reader, key: str, where: str) -> ApprovalAction:
    return read_choice(value.get(key), APPROVAL_ACTIONS, f"{where}.{key}")
