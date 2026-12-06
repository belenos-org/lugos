# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The pure rules of approval requests (ADR 0004, section 4).

Records from interrupts, expiry read from the clock's time, idempotent answers, and the answers a
run resumes with.
"""

import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Literal

from lugos.core import (
    UNSET,
    Absent,
    AgentEvent,
    ApprovalAnswer,
    ApprovalRecord,
    ApprovalRequest,
    Approved,
    Denied,
    Interrupted,
    JsonValue,
    LugosConfigError,
    SerializedRunState,
    Unset,
)
from lugos.core import ApprovalUpdate as Update

from .elicitation import check_elicitation


@dataclass(frozen=True, slots=True, kw_only=True)
class RecordOptions:
    """Who may answer the requests of an interrupt, and how long they stay answerable.

    `ttl_ms` is a positive whole number of milliseconds from the time of `record`; a request
    expires once `expires_at` is reached. An elicitation request is assigned to its `asker` alone,
    the user it asks; recording one needs `asker`.
    """

    assignees: Sequence[str]
    ttl_ms: float
    asker: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class AnswerInput:
    """A human's answer, with the actor recorded as `answered_by`."""

    actor: str
    answer: ApprovalAnswer


@dataclass(frozen=True, slots=True, kw_only=True)
class AnswerOutcome:
    """The outcome of `answer`: `ok`, `conflict` and `expired` carry the record as read.

    `missing`, `invalid` and `forbidden` carry none and wrote nothing.
    """

    kind: Literal["ok", "conflict", "expired", "missing", "invalid", "forbidden"]
    record: ApprovalRecord | None = None


def interrupts_of(events: AgentEvent | Sequence[AgentEvent]) -> list[Interrupted]:
    """Return the `interrupt` events among one event or a run's events; they share one run."""
    listed = events if isinstance(events, Sequence) else [events]
    found = [event for event in listed if isinstance(event, Interrupted)]
    if len({event.state.run_id for event in found}) > 1:
        raise LugosConfigError("record takes the interrupts of one run at a time")
    return found


def new_records(
    interrupts: Sequence[Interrupted], options: RecordOptions, now: int
) -> list[ApprovalRecord]:
    """Return one pending record per interrupt, created at `now`, with its effect and reason."""
    ttl = options.ttl_ms
    # Times are integer milliseconds, so a fractional time to live is refused (divergence D-13).
    if not (math.isfinite(ttl) and ttl > 0 and float(ttl).is_integer()):
        raise LugosConfigError(f"ttlMs must be a positive number of milliseconds, not {ttl}")
    records: list[ApprovalRecord] = []
    for event in interrupts:
        request = event.request
        owners = tuple(options.assignees)
        if request.elicitation is not None:
            if options.asker is None:
                raise LugosConfigError("an elicitation is recorded with asker")
            owners = (options.asker,)
        call = request.call
        records.append(
            ApprovalRecord(
                request_id=request.request_id,
                run_id=event.state.run_id,
                call_id=None if call is None else call.call_id,
                tool_name=None if call is None else call.name,
                input=UNSET if call is None else _parsed(call.input),
                effect=request.effect,
                elicitation=request.elicitation,
                outcome_unknown=request.outcome_unknown,
                request_reason=request.reason,
                assignees=owners,
                created_at=now,
                expires_at=now + int(ttl),
                status="pending",
                version=0,
            )
        )
    return records


def _parsed(text: str) -> JsonValue:
    """Return the model's input as JSON, or its text when it does not parse."""
    try:
        value: JsonValue = json.loads(text)
    except ValueError:
        return text
    return value


def read_at(record: ApprovalRecord, now: int) -> ApprovalRecord:
    """Return the record as read at `now`: a pending one past its `expires_at` reads expired."""
    if record.status == "pending" and now >= record.expires_at:
        return replace(record, status="expired")
    return record


def decide_answer(record: ApprovalRecord, input: AnswerInput, now: int) -> Update | AnswerOutcome:
    """Return what an answer does to a record read at `now`: an update to write, or an outcome.

    An elicitation answered by anyone but its assignees is `forbidden`; an answer that does not fit
    its request is `invalid`.
    """
    if record.elicitation is not None and input.actor not in record.assignees:
        return AnswerOutcome(kind="forbidden")
    if not _fits(record, input.answer):
        return AnswerOutcome(kind="invalid")
    update = _update_for(input, now)
    if record.status == "pending":
        return update
    if record.status == "expired":
        return AnswerOutcome(kind="expired", record=record)
    same = (
        record.status == update.status
        and record.answered_by == update.answered_by
        and record.action == update.action
        and same_json(record.edited_input, update.edited_input)
        and same_json(record.content, update.content)
    )
    return AnswerOutcome(kind="ok" if same else "conflict", record=record)


def _fits(record: ApprovalRecord, answer: ApprovalAnswer) -> bool:
    """Tell whether an answer fits its request.

    An elicitation is approved with `content` its form accepts and no `input`, or denied.

    Any other request takes neither `content` nor `action`, and an unknown outcome no `input`.
    """
    if isinstance(answer, Denied):
        return record.elicitation is not None or answer.action is None
    if record.outcome_unknown is not None and not isinstance(answer.input, Unset):
        return False
    if record.elicitation is None:
        return isinstance(answer.content, Unset)
    return (
        isinstance(answer.input, Unset)
        and not isinstance(answer.content, Unset)
        and not check_elicitation(record.elicitation.requested_schema, answer.content)
    )


def _update_for(input: AnswerInput, now: int) -> Update:
    """Return the update of an answer.

    A declined or cancelled elicitation keeps MCP's `action`, with reason `declined` or `cancelled`.
    """
    answer, actor = input.answer, input.actor
    if isinstance(answer, Denied):
        if answer.action is not None:
            reason = "declined" if answer.action == "decline" else "cancelled"
            return Update(
                status="denied",
                answered_by=actor,
                answered_at=now,
                action=answer.action,
                reason=reason,
            )
        return Update(status="denied", answered_by=actor, answered_at=now, reason=answer.reason)
    if not isinstance(answer.content, Unset):
        return Update(
            status="approved",
            answered_by=actor,
            answered_at=now,
            content=answer.content,
            action="accept",
        )
    if isinstance(answer.input, Unset):
        return Update(status="approved", answered_by=actor, answered_at=now)
    return Update(status="edited", answered_by=actor, answered_at=now, edited_input=answer.input)


def resumable_by(state: SerializedRunState, agent: str | None) -> bool:
    """Tell whether a resume for `agent` may read the stored run state.

    Always when no agent is named, else only the state that agent recorded: any other agent reads
    it as missing.
    """
    return agent is None or state.agent == agent


def records_for(
    run_id: str, requests: Sequence[ApprovalRequest], stored: Sequence[ApprovalRecord | None]
) -> list[ApprovalRecord | None]:
    """Return each request's stored record; None when it has none, or one of another run or call."""
    return [
        record
        if record is not None
        and record.run_id == run_id
        and record.call_id == (None if request.call is None else request.call.call_id)
        else None
        for request, record in zip(requests, stored, strict=True)
    ]


def answers_for(
    requests: Sequence[ApprovalRequest], records: Sequence[ApprovalRecord | None]
) -> tuple[ApprovalRecord, ...] | dict[str, ApprovalAnswer]:
    """Return the records still pending, or the answers a run resumes with, by request id.

    A request without a record, or with an expired one, resumes as denied.
    """
    pending = tuple(
        record for record in records if record is not None and record.status == "pending"
    )
    if pending:
        return pending
    return {
        request.request_id: _answer_of(record)
        for request, record in zip(requests, records, strict=True)
    }


def _answer_of(record: ApprovalRecord | None) -> ApprovalAnswer:
    if record is None:
        return Denied()
    match record.status:
        case "approved":
            return Approved(content=record.content)
        case "edited":
            return Approved(input=record.edited_input)
        case "expired":
            return Denied(reason="expired")
        case _:
            action = record.action if record.action != "accept" else None
            return Denied(reason=record.reason, action=action)


def same_json(a: JsonValue | Absent, b: JsonValue | Absent) -> bool:
    """Tell deep equality of JSON data, whatever the key order; `true` is not `1`."""
    if isinstance(a, bool | Unset) or isinstance(b, bool | Unset) or a is None or b is None:
        return a is b
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same_json(x, y) for x, y in zip(a, b, strict=True))
    if isinstance(a, Mapping) and isinstance(b, Mapping):
        return a.keys() == b.keys() and all(same_json(a[key], b[key]) for key in a)
    if isinstance(a, list | Mapping) or isinstance(b, list | Mapping):
        return False
    return a == b
