# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The audit entries (ADR 0017, section 6): one JSON-safe shape for every audit wrapper.

An entry says when, who, what and the ids that correlate it, and holds strings, numbers and
booleans only; absent fields are omitted. Its keys are held in the order the reference writes
them, which `audit_entry_to_json` keeps.
"""

from typing import Literal, Required, TypeAlias, TypedDict

from lugos.core import (
    UNSET,
    AgentEvent,
    ApprovalRecord,
    ApprovalRequest,
    Approvals,
    Approved,
    DecisionMade,
    Deny,
    Effect,
    Guide,
    HookName,
    Interrupt,
    Interrupted,
    JsonValue,
    Proceed,
    RunFailed,
    RunFinished,
    RunStarted,
    SerializedRunState,
)

from .stores import StoreKind

AuditType: TypeAlias = Literal[
    "run.started",
    "approval.applied",
    "hook.decision",
    "approval.raised",
    "run.ended",
    "approval.requested",
    "approval.answered",
    "run.claimed",
    "resume.refused",
    "run.released",
    "store.deleted",
    "store.pruned",
]
"""What an audit entry records."""


class _Keys(TypedDict, total=False):
    """The optional keys of an entry, in the reference's order."""

    actor: str
    tenant: str
    agent: str
    run_id: str
    request_id: str
    call_id: str
    tool_name: str
    effect: Effect
    hook: HookName
    store: StoreKind
    id: str
    outcome: str
    code: str
    resumed: bool
    count: int
    before: float
    reason: str


class AuditFields(_Keys, total=False):
    """What an entry says before the wrapper adds its time, actor and tenant."""

    type: Required[AuditType]


class AuditEntry(AuditFields, total=False):
    """One audit entry, its keys in the reference's order.

    `at` is the wrapper's clock, in milliseconds. `actor` is the wrapper's actor, the answering
    actor or the asker; `hook` is set on `hook.decision` only; `id` is the record a store entry is
    about; `outcome` is an answer status, a refusal, a decision kind, a stop reason, `error` or
    `ok`; `code` is an error code, a not-ready reason, `decline` or `cancel`, or
    `outcome_unknown`; `reason` is free text, written only with `content="entry"`.
    """

    at: Required[int]


_KINDS = {Deny: "deny", Guide: "guide", Interrupt: "interrupt"}
_CAMEL = {
    "run_id": "runId",
    "request_id": "requestId",
    "call_id": "callId",
    "tool_name": "toolName",
}


def audit_entry_to_json(entry: AuditEntry) -> dict[str, JsonValue]:
    """Return the reference's JSON form of an entry: camelCase keys, in the entry's order."""
    return {
        _CAMEL.get(key, key): value
        for key, value in entry.items()
        if isinstance(value, str | int | float)
    }


def entry_of(at: int, actor: str | None, tenant: str | None, fields: AuditFields) -> AuditEntry:
    """Return the entry of `fields` at `at`, after the actor and the tenant when they are given."""
    head: _Keys = {}
    if actor is not None:
        head["actor"] = actor
    if tenant is not None:
        head["tenant"] = tenant
    return {"at": at, **head, **fields}


def reason_of(content: bool, text: str | None) -> _Keys:
    """Return the free-text reason, kept only when the caller asked for content in entries."""
    return {"reason": text} if content and text is not None else {}


def _request_ids(request: ApprovalRequest) -> _Keys:
    ids: _Keys = {"request_id": request.request_id}
    if request.call is not None:
        ids["call_id"], ids["tool_name"] = request.call.call_id, request.call.name
    if request.effect is not None:
        ids["effect"] = request.effect
    return ids


def record_ids(record: ApprovalRecord) -> _Keys:
    """Return the ids and the effect of an approval record."""
    ids: _Keys = {"run_id": record.run_id, "request_id": record.request_id}
    if record.call_id is not None:
        ids["call_id"] = record.call_id
    if record.tool_name is not None:
        ids["tool_name"] = record.tool_name
    if record.effect is not None:
        ids["effect"] = record.effect
    return ids


def event_entry(
    event: AgentEvent, run_id: str, agent: str, content: bool, resumed: bool
) -> AuditFields | None:
    """Return the entry an event of a run gives, or None.

    A resumed run's `run.started` gives none: its entries were written before its first pull
    (`resume_entries`).
    """
    ids: _Keys = {"run_id": run_id, "agent": agent}
    match event:
        case RunStarted() if not resumed:
            return {"type": "run.started", **ids, "resumed": False}
        case DecisionMade(hook=hook, decision=decision) if not isinstance(decision, Proceed):
            text = decision.feedback if isinstance(decision, Guide) else decision.reason
            outcome: _Keys = {"hook": hook, "outcome": _KINDS[type(decision)]}
            return {"type": "hook.decision", **ids, **outcome, **reason_of(content, text)}
        case Interrupted(request=request):
            unknown: _Keys = {} if request.outcome_unknown is None else {"code": "outcome_unknown"}
            reason = reason_of(content, request.reason)
            return {"type": "approval.raised", **ids, **_request_ids(request), **unknown, **reason}
        case RunFinished(stop_reason=stop_reason):
            return {"type": "run.ended", **ids, "outcome": stop_reason}
        case RunFailed(error=error):
            code: _Keys = {} if error.code is None else {"code": error.code}
            return {"type": "run.ended", **ids, "outcome": "error", **code}
        case _:
            return None


def resume_entries(
    state: SerializedRunState, approvals: Approvals, content: bool
) -> list[AuditFields]:
    """Return the entries of a resume: its start, then each request of `state` with an answer."""
    ids: _Keys = {"run_id": state.run_id, "agent": state.agent}
    entries: list[AuditFields] = [{"type": "run.started", **ids, "resumed": True}]
    for request in state.approvals:
        given = approvals.get(request.request_id)
        if given is None:
            continue
        answer: _Keys
        if isinstance(given, Approved):
            answer = {"outcome": "approved" if given.input is UNSET else "edited"}
        else:
            answer = {"outcome": "denied"}
            if given.action is not None:
                answer["code"] = given.action
            answer = {**answer, **reason_of(content, given.reason)}
        entries.append({"type": "approval.applied", **ids, **_request_ids(request), **answer})
    return entries
