# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The checks of a resume that read no store (ADR 0006, section 5, step 3).

Which answer each entry gives, whether the entries name one run, whether the actor is an
elicitation's asker, and whether an answer contradicts a recorded one. Pure: the router reads the
records and writes the answers.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from lugos.core import (
    UNSET,
    Absent,
    ApprovalAnswer,
    ApprovalRecord,
    ApprovalRequest,
    Approved,
    Denied,
    Elicitation,
    JsonValue,
    ToolCall,
    json_text,
)
from lugos.hitl import check_elicitation

from .input import AguiResumeEntry


def _only(payload: Mapping[str, JsonValue], keys: tuple[str, ...]) -> bool:
    return all(key in keys for key in payload)


def answer_of(
    entry: AguiResumeEntry, elicitation: Elicitation | None = None
) -> ApprovalAnswer | None:
    """Return the answer an entry gives to a request, or None.

    For an elicitation, a `resolved` payload is MCP's `ElicitResult` with no other key:
    `{action: 'accept', content}` whose `content` the form accepts, or `{action: 'decline' |
    'cancel'}`; `cancelled` is the action `cancel`. For any other request, a `resolved` payload is
    `{answer: 'approved', input?}` or `{answer: 'denied', reason?}` with no other key, and
    `cancelled` is denied with the reason `cancelled`.
    """
    payload = entry.payload
    if elicitation is not None:
        if entry.status == "cancelled":
            return Denied(action="cancel")
        if not isinstance(payload, dict):
            return None
        action = payload.get("action")
        if action == "accept" and _only(payload, ("action", "content")) and "content" in payload:
            content = payload["content"]
            issues = check_elicitation(elicitation.requested_schema, content)
            return Approved(content=content) if not issues else None
        if action in ("decline", "cancel") and _only(payload, ("action",)):
            return Denied(action="decline" if action == "decline" else "cancel")
        return None
    if entry.status == "cancelled":
        return Denied(reason="cancelled")
    if not isinstance(payload, dict):
        return None
    answer = payload.get("answer")
    if answer == "approved" and _only(payload, ("answer", "input")):
        return Approved(input=payload.get("input", UNSET))
    if answer == "denied" and _only(payload, ("answer", "reason")):
        reason = payload.get("reason", UNSET)
        if reason is UNSET:
            return Denied()
        return Denied(reason=reason) if isinstance(reason, str) else None
    return None


def _same(a: JsonValue | Absent, b: JsonValue | Absent) -> bool:
    """Deep equality of JSON data, whatever the key order; a boolean is never a number."""
    if isinstance(a, list):
        return isinstance(b, list) and len(a) == len(b) and all(map(_same, a, b))
    if isinstance(a, dict):
        return (
            isinstance(b, dict)
            and a.keys() == b.keys()
            and all(_same(value, b[key]) for key, value in a.items())
        )
    if isinstance(a, bool) or isinstance(b, bool):
        return a is b
    return not isinstance(b, (list, dict)) and a == b


def _contradicts(record: ApprovalRecord, answer: ApprovalAnswer, actor: str) -> bool:
    """Tell whether `answer` by `actor` differs from the answer recorded on `record`.

    By the same rule as `lugos-hitl`: the status, the actor, the action, the edited input and the
    content. Pending and expired records hold no answer.
    """
    if record.status in ("pending", "expired"):
        return False
    if isinstance(answer, Denied):
        status, action, edited, content = "denied", answer.action, UNSET, UNSET
    else:
        edited, content = answer.input, answer.content
        status = "approved" if edited is UNSET else "edited"
        action = None if content is UNSET else "accept"
    return (
        record.status != status
        or record.answered_by != actor
        or record.action != action
        or not _same(record.edited_input, edited)
        or not _same(record.content, content)
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class PlannedAnswer:
    """One answer to write: the request and what it answers."""

    record: ApprovalRecord
    answer: ApprovalAnswer


@dataclass(frozen=True, slots=True, kw_only=True)
class ResumePlan:
    """The run to resume and the answers to write."""

    run_id: str
    answers: tuple[PlannedAnswer, ...]


def plan_resume(
    entries: Sequence[AguiResumeEntry], records: Sequence[ApprovalRecord | None], actor: str
) -> Literal[400, 403, 404, 409] | ResumePlan:
    """Check the entries against the records read for them, in order.

    An unknown request gives 404; a repeated request, requests of two runs, an invalid payload or
    an `input` on an unknown-outcome request (a retry under the same idempotency key) give 400; an
    elicitation answered by anyone but its assignees (its asker) gives 403; an answer that
    contradicts a recorded one gives 409. Otherwise, the run to resume and the answers to write.
    """
    known = [record for record in records if record is not None]
    if len(known) < len(entries):
        return 404
    run_ids = {record.run_id for record in known}
    if len(run_ids) != 1 or len({record.request_id for record in known}) != len(known):
        return 400
    answers: list[PlannedAnswer] = []
    for entry, record in zip(entries, known, strict=True):
        answer = answer_of(entry, record.elicitation)
        if answer is None:
            return 400
        if record.outcome_unknown and isinstance(answer, Approved) and answer.input is not UNSET:
            return 400
        answers.append(PlannedAnswer(record=record, answer=answer))
    if any(record.elicitation and actor not in record.assignees for record in known):
        return 403
    if any(_contradicts(each.record, each.answer, actor) for each in answers):
        return 409
    return ResumePlan(run_id=known[0].run_id, answers=tuple(answers))


def request_of(record: ApprovalRecord) -> ApprovalRequest:
    """Return the request a pending record was recorded from, as an AG-UI interrupt lists it.

    An elicitation keeps its question, an unknown-outcome request its idempotency key; a tool
    call's input is its JSON text again.
    """
    call = None
    if record.call_id is not None and record.tool_name is not None:
        value = None if record.input is UNSET else record.input
        call = ToolCall(call_id=record.call_id, name=record.tool_name, input=json_text(value))
    return ApprovalRequest(
        request_id=record.request_id,
        reason=record.request_reason or "",
        call=call,
        effect=record.effect,
        elicitation=record.elicitation,
        outcome_unknown=record.outcome_unknown,
    )


def iso_time(ms: int) -> str:
    """Return milliseconds since the Unix epoch in ISO 8601 UTC, as `toISOString` writes them.

    For years 0 to 9999. Computed by hand (days to civil date) so that this layer reads no
    ambient time.
    """
    days, in_day = divmod(ms, 86_400_000)
    z = days + 719_468
    era, doe = divmod(z, 146_097)
    yoe = (doe - doe // 1460 + doe // 36_524 - doe // 146_096) // 365
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    day = doy - (153 * mp + 2) // 5 + 1
    month = mp + 3 if mp < 10 else mp - 9
    year = yoe + era * 400 + (1 if month <= 2 else 0)
    hours, rest = divmod(in_day, 3_600_000)
    minutes, rest = divmod(rest, 60_000)
    seconds, millis = divmod(rest, 1000)
    return f"{year:04}-{month:02}-{day:02}T{hours:02}:{minutes:02}:{seconds:02}.{millis:03}Z"
