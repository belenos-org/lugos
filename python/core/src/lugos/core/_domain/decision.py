# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Hook decisions, approval requests and their answers."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, TypeAlias

from .json import UNSET, Absent, JsonObject, JsonSchema, JsonValue, read, read_as, tag, write
from .tool_call import Effect, ToolCall

HookName: TypeAlias = Literal["beforeModel", "afterModel", "beforeTool", "afterTool"]
"""A point where middleware is consulted."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Elicitation:
    """What a tool asks the user, with MCP's field names; lugos does not read `requested_schema`."""

    message: str
    requested_schema: JsonSchema


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolElicitation:
    """What a tool returns from `execute` to ask the user; an approved resume runs the call again.

    The resumed call gets the answer as `ctx.answer` and `carry`, the tool's opaque state, as
    `ctx.carry`. Only an instance of this class is an ask: a plain mapping with the same keys is a
    value.
    """

    elicitation: Elicitation
    carry: JsonValue | Absent = UNSET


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


@tag("answer", "approved")
@dataclass(frozen=True, slots=True, kw_only=True)
class Approved:
    """An approval: an edited `input` for the tool call, or an elicitation's `content`, if any."""

    input: JsonValue | Absent = UNSET
    content: JsonValue | Absent = UNSET


@tag("answer", "denied")
@dataclass(frozen=True, slots=True, kw_only=True)
class Denied:
    """A denial, with a `reason` sent back to the model, or an elicitation's MCP `action`."""

    reason: str | None = None
    action: Literal["decline", "cancel"] | None = None


ApprovalAnswer: TypeAlias = Approved | Denied
"""A human's answer to an approval request."""

Approvals: TypeAlias = Mapping[str, ApprovalAnswer]
"""The answers to approval requests, by `request_id`, given when a run resumes."""


@tag("kind", "proceed")
@dataclass(frozen=True, slots=True, kw_only=True)
class Proceed:
    """The hook lets the run go on."""


@tag("kind", "deny")
@dataclass(frozen=True, slots=True, kw_only=True)
class Deny:
    """The hook refuses, with a reason."""

    reason: str


@tag("kind", "guide")
@dataclass(frozen=True, slots=True, kw_only=True)
class Guide:
    """The hook sends feedback to the model instead."""

    feedback: str


@tag("kind", "interrupt")
@dataclass(frozen=True, slots=True, kw_only=True)
class Interrupt:
    """The hook asks for an outside answer; the runtime makes it an `ApprovalRequest`."""

    reason: str


Decision: TypeAlias = Proceed | Deny | Guide | Interrupt
"""What a hook returns."""


def approval_request_to_json(request: ApprovalRequest) -> JsonObject:
    """Return the reference's JSON form of an approval request."""
    return write(ApprovalRequest, request)


def approval_request_from_json(value: JsonValue, where: str = "request") -> ApprovalRequest:
    """Read an approval request."""
    return read(ApprovalRequest, value, where)


def approval_answer_to_json(answer: ApprovalAnswer) -> JsonObject:
    """Return the reference's JSON form of an approval answer."""
    return write(ApprovalAnswer, answer)


def approval_answer_from_json(value: JsonValue, where: str = "answer") -> ApprovalAnswer:
    """Read an approval answer."""
    answer = read_as(ApprovalAnswer, value, where)
    assert isinstance(answer, ApprovalAnswer)
    return answer


def decision_to_json(decision: Decision) -> JsonObject:
    """Return the reference's JSON form of a hook decision."""
    return write(Decision, decision)


def decision_from_json(value: JsonValue, where: str = "decision") -> Decision:
    """Read a hook decision."""
    decision = read_as(Decision, value, where)
    assert isinstance(decision, Decision)
    return decision
