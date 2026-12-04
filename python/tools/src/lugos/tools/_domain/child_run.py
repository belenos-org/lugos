# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A child run as a tool outcome (ADR 0016, section 11).

A `tool_failed` naming why it stopped, or, when it is interrupted, a returned ask carrying its
state; and, on an approved resume, the child's answers read from the parent's.
"""

from dataclasses import dataclass

from lugos.core import (
    UNSET,
    Absent,
    ApprovalRequest,
    Approvals,
    Approved,
    Denied,
    Elicitation,
    JsonValue,
    LugosError,
    RunResult,
    SerializedRunState,
    ToolElicitation,
    ToolError,
    run_state_from_json,
    run_state_to_json,
)


@dataclass(frozen=True, slots=True)
class Carried:
    """Where a resumed tool call starts: the child's segment and its state."""

    segment: int
    state: SerializedRunState


def _failed(message: str) -> ToolError:
    return ToolError(code="tool_failed", message=message)


def read_carry(carry: JsonValue) -> Carried | ToolError:
    """Read back the carry of a returned ask: lugos wrote it, but it comes from a stored state."""
    segment = carry.get("round") if isinstance(carry, dict) else None
    if isinstance(segment, int) and not isinstance(segment, bool) and segment >= 1:
        assert isinstance(carry, dict)
        try:
            return Carried(segment, run_state_from_json(carry.get("state")))
        except LugosError:
            pass
    return _failed("the agent tool’s carry is not one lugos wrote")  # noqa: RUF001 (the reference's)


def answers_of(state: SerializedRunState, answer: JsonValue | Absent) -> Approvals:
    """Return the child's answers.

    The ask's content answers one elicitation; otherwise each request is approved by its boolean.
    """
    only = state.approvals[0] if state.approvals else None
    if only is not None and only.elicitation is not None:
        return {only.request_id: Approved() if answer is UNSET else Approved(content=answer)}
    fields = answer if isinstance(answer, dict) else {}
    return {
        request.request_id: Approved() if fields.get(request.request_id) is True else Denied()
        for request in state.approvals
    }


def _describe(request: ApprovalRequest) -> str:
    if request.call is None:
        return request.reason
    return f"{request.reason} (tool {request.call.name}, effect {request.effect or 'unknown'})"


def _ask_for(name: str, state: SerializedRunState, segment: int) -> ToolElicitation | ToolError:
    """Return the ask of an interrupted child, its state in the carry, or why it cannot ask."""
    requests = state.approvals
    questions = [request for request in requests if request.elicitation is not None]
    carry: JsonValue = {"round": segment + 1, "state": run_state_to_json(state)}
    if len(requests) == 1 and requests[0].elicitation is not None:
        return ToolElicitation(elicitation=requests[0].elicitation, carry=carry)
    if questions:
        return _failed(
            f"the subagent {name} asks {len(questions)} question(s) and"
            f" {len(requests) - len(questions)} approval(s) at once: an agent tool forwards one"
            " question, or approvals only"
        )
    properties: dict[str, JsonValue] = {
        request.request_id: {
            "type": "boolean",
            "title": "Approve",
            "description": _describe(request),
        }
        for request in requests
    }
    schema: dict[str, JsonValue] = {
        "type": "object",
        "properties": properties,
        "required": list(properties),
    }
    message = f"The subagent {name} asks for approval."
    return ToolElicitation(
        elicitation=Elicitation(message=message, requested_schema=schema), carry=carry
    )


def stopped(name: str, result: RunResult, segment: int) -> ToolElicitation | ToolError | None:
    """Why a child that did not end cannot give a value: an ask, or a `tool_failed`; else None."""
    if result.error is not None:
        code = result.error.name if result.error.code is None else result.error.code
        return _failed(f"the subagent {name} failed with {code}: {result.error.message}")
    if result.stop_reason == "interrupted" and result.state is not None:
        return _ask_for(name, result.state, segment)
    return (
        None
        if result.stop_reason == "end"
        else _failed(f"the subagent {name} stopped: {result.stop_reason}")
    )
