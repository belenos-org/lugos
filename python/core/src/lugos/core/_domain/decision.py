# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Hook decisions, approval requests and their answers."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final, Literal, TypeAlias, get_args

from .json import (
    UNSET,
    Absent,
    JsonObject,
    JsonSchema,
    JsonValue,
    Reader,
    invalid,
    optional,
    put,
    put_some,
    read_choice,
    read_json,
    read_object,
    read_optional_str,
    read_str,
)
from .tool_call import EFFECTS, Effect, ToolCall, tool_call_from_json, tool_call_to_json

HookName: TypeAlias = Literal["beforeModel", "afterModel", "beforeTool", "afterTool"]
"""A point where middleware is consulted."""

HOOK_NAMES: Final[tuple[HookName, ...]] = get_args(HookName)


@dataclass(frozen=True, slots=True, kw_only=True)
class Elicitation:
    """What a tool asks the user, with MCP's field names; lugos does not read `requested_schema`."""

    message: str
    requested_schema: JsonSchema


@dataclass(frozen=True, slots=True, kw_only=True)
class OutcomeUnknown:
    """Marks a tool call that may have run, by its idempotency key."""

    key: str


@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalRequest:
    """A request for an outside answer, answered by `request_id` when the run resumes.

    A request about a tool call carries the tool's `effect`; an `elicitation` asks the user a
    question instead of an approval. `carry` is a returned ask's opaque state (absent, `UNSET`, or
    any JSON value, `None` included); `outcome_unknown` is set when the tool call may have run.
    """

    request_id: str
    reason: str
    call: ToolCall | None = None
    effect: Effect | None = None
    elicitation: Elicitation | None = None
    carry: JsonValue | Absent = UNSET
    outcome_unknown: OutcomeUnknown | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Approved:
    """An approval: an edited `input` for the tool call, or an elicitation's `content`, if any."""

    input: JsonValue | Absent = UNSET
    content: JsonValue | Absent = UNSET


@dataclass(frozen=True, slots=True, kw_only=True)
class Denied:
    """A denial, with a `reason` sent back to the model, or an elicitation's MCP `action`."""

    reason: str | None = None
    action: Literal["decline", "cancel"] | None = None


ApprovalAnswer: TypeAlias = Approved | Denied
"""A human's answer to an approval request."""

Approvals: TypeAlias = Mapping[str, ApprovalAnswer]
"""The answers to approval requests, by `request_id`, given when a run resumes."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Proceed:
    """The hook lets the run go on."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Deny:
    """The hook refuses, with a reason."""

    reason: str


@dataclass(frozen=True, slots=True, kw_only=True)
class Guide:
    """The hook sends feedback to the model instead."""

    feedback: str


@dataclass(frozen=True, slots=True, kw_only=True)
class Interrupt:
    """The hook asks for an outside answer; the runtime makes it an `ApprovalRequest`."""

    reason: str


Decision: TypeAlias = Proceed | Deny | Guide | Interrupt
"""What a hook returns."""

_DENIED_ACTIONS: Final[tuple[Literal["decline", "cancel"], ...]] = ("decline", "cancel")


def elicitation_to_json(elicitation: Elicitation) -> JsonObject:
    """Return the reference's JSON form of an elicitation."""
    return {"message": elicitation.message, "requestedSchema": elicitation.requested_schema}


def read_elicitation(value: Reader, key: str, where: str) -> Elicitation:
    """Read the elicitation at `key`."""
    item = read_object(value.get(key), f"{where}.{key}")
    return Elicitation(
        message=read_str(item, "message", f"{where}.{key}"),
        requested_schema=dict(
            read_object(item.get("requestedSchema"), f"{where}.{key}.requestedSchema")
        ),
    )


def read_outcome_unknown(value: Reader, key: str, where: str) -> OutcomeUnknown:
    """Read the `{key}` object of a tool call that may have run."""
    return OutcomeUnknown(key=read_str(read_object(value.get(key), f"{where}.{key}"), "key", where))


def read_effect(value: Reader, key: str, where: str) -> Effect:
    """Read the effect at `key`."""
    return read_choice(value.get(key), EFFECTS, f"{where}.{key}")


def _read_action(value: Reader, key: str, where: str) -> Literal["decline", "cancel"]:
    return read_choice(value.get(key), _DENIED_ACTIONS, f"{where}.{key}")


def _read_call(value: Reader, key: str, where: str) -> ToolCall:
    return tool_call_from_json(value.get(key), f"{where}.{key}")


def approval_request_to_json(request: ApprovalRequest) -> JsonObject:
    """Return the reference's JSON form of an approval request."""
    value: JsonObject = {"requestId": request.request_id, "reason": request.reason}
    put_some(value, "call", None if request.call is None else tool_call_to_json(request.call))
    put_some(value, "effect", request.effect)
    elicitation = request.elicitation
    put_some(
        value, "elicitation", None if elicitation is None else elicitation_to_json(elicitation)
    )
    put(value, "carry", request.carry)
    unknown = request.outcome_unknown
    put_some(value, "outcomeUnknown", None if unknown is None else {"key": unknown.key})
    return value


def approval_request_from_json(value: JsonValue, where: str = "request") -> ApprovalRequest:
    """Read an approval request."""
    item = read_object(value, where)
    return ApprovalRequest(
        request_id=read_str(item, "requestId", where),
        reason=read_str(item, "reason", where),
        call=optional(item, "call", where, _read_call),
        effect=optional(item, "effect", where, read_effect),
        elicitation=optional(item, "elicitation", where, read_elicitation),
        carry=read_json(item, "carry"),
        outcome_unknown=optional(item, "outcomeUnknown", where, read_outcome_unknown),
    )


def approval_answer_to_json(answer: ApprovalAnswer) -> JsonObject:
    """Return the reference's JSON form of an approval answer."""
    match answer:
        case Approved(input=input, content=content):
            value: JsonObject = {"answer": "approved"}
            put(value, "input", input)
            put(value, "content", content)
        case Denied(reason=reason, action=action):
            value = {"answer": "denied"}
            put_some(value, "reason", reason)
            put_some(value, "action", action)
    return value


def approval_answer_from_json(value: JsonValue, where: str = "answer") -> ApprovalAnswer:
    """Read an approval answer."""
    item = read_object(value, where)
    answer = item.get("answer")
    if answer == "approved":
        return Approved(input=read_json(item, "input"), content=read_json(item, "content"))
    if answer == "denied":
        return Denied(
            reason=read_optional_str(item, "reason", where),
            action=optional(item, "action", where, _read_action),
        )
    raise invalid(f"{where}.answer", "approved or denied")


def decision_to_json(decision: Decision) -> JsonObject:
    """Return the reference's JSON form of a hook decision."""
    match decision:
        case Proceed():
            return {"kind": "proceed"}
        case Deny(reason=reason):
            return {"kind": "deny", "reason": reason}
        case Guide(feedback=feedback):
            return {"kind": "guide", "feedback": feedback}
        case Interrupt(reason=reason):
            return {"kind": "interrupt", "reason": reason}


def decision_from_json(value: JsonValue, where: str = "decision") -> Decision:
    """Read a hook decision."""
    item = read_object(value, where)
    kind = item.get("kind")
    if kind == "proceed":
        return Proceed()
    if kind == "deny":
        return Deny(reason=read_str(item, "reason", where))
    if kind == "guide":
        return Guide(feedback=read_str(item, "feedback", where))
    if kind == "interrupt":
        return Interrupt(reason=read_str(item, "reason", where))
    raise invalid(f"{where}.kind", "proceed, deny, guide or interrupt")
