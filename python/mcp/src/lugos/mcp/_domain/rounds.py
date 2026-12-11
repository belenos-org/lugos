# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The rounds of an input-required tool call (ADR 0010, section 4).

Each server question becomes a returned ask, and its answers, gathered in the ask's carry, go
back with the retry. The carry is JSON in the run state:
`{requestState?, pending: [{key, message, requestedSchema}, …], collected: {…}, round}`; the first
`pending` question is the one being asked, and `round` counts the server's input-required results.
"""

from collections.abc import Mapping
from dataclasses import dataclass

from lugos.core import (
    UNSET,
    Absent,
    Elicitation,
    Invalid,
    JsonValue,
    ToolElicitation,
    ToolError,
)
from lugos.hitl import check_elicitation, parse_elicitation

from .tools import failed, is_object


@dataclass(frozen=True, slots=True, kw_only=True)
class Send:
    """The next `tools/call` to send: its round, and the answers and state it carries, if any."""

    round: int
    input_responses: dict[str, JsonValue] | None = None
    request_state: str | None = None


Step = Send | ToolElicitation | ToolError
"""The next `tools/call` to send, or the call's end: an ask, or an error for the model."""


def _question_of(value: JsonValue) -> dict[str, JsonValue] | None:
    if not is_object(value):
        return None
    key, message, schema = value.get("key"), value.get("message"), value.get("requestedSchema")
    if not isinstance(key, str) or not isinstance(message, str) or not is_object(schema):
        return None
    return {"key": key, "message": message, "requestedSchema": schema}


def _ask(question: Mapping[str, JsonValue], carry: dict[str, JsonValue]) -> ToolElicitation:
    message, schema = question["message"], question["requestedSchema"]
    assert isinstance(message, str) and isinstance(schema, dict)
    return ToolElicitation(
        elicitation=Elicitation(message=message, requested_schema=schema), carry=carry
    )


def _whole(round: JsonValue) -> int | None:
    """Return `round` as an integer when lugos can have written it, else `None`.

    lugos writes a whole count from 0 below 2^64 (`3`, read back as `3` or `3.0`); any other
    round comes from a tampered carry (D-56).
    """
    if isinstance(round, bool) or not isinstance(round, (int, float)):
        return None
    if isinstance(round, float) and not round.is_integer():
        return None
    return int(round) if 0 <= round < 2**64 else None


def _carry_of(value: JsonValue) -> dict[str, JsonValue] | None:
    if not is_object(value):
        return None
    pending, collected, number = value.get("pending"), value.get("collected"), value.get("round")
    questions = [_question_of(item) for item in pending] if isinstance(pending, list) else []
    kept: list[JsonValue] = [question for question in questions if question is not None]
    number = _whole(number)
    if number is None:
        return None
    if not is_object(collected) or not kept or len(kept) < len(questions):
        return None
    carry: dict[str, JsonValue] = {"pending": kept, "collected": collected, "round": number}
    if "requestState" in value:
        if not isinstance(value["requestState"], str):
            return None
        carry["requestState"] = value["requestState"]
    return carry


def start_of(carried: JsonValue | Absent, answer: JsonValue | Absent) -> Step:
    """Return where a call starts.

    A first `tools/call`, or, when it runs again with the user's `answer`, the next question of
    the same result, or the retry with every answer, checked again first.
    """
    if carried is UNSET:
        return Send(round=0)
    carry = _carry_of(carried)
    if carry is None:
        return failed("the MCP call’s carry is not one lugos wrote")  # noqa: RUF001 (the reference's)
    pending = carry["pending"]
    assert isinstance(pending, list)
    asked = pending[0]
    assert isinstance(asked, dict)
    content = None if answer is UNSET else answer
    issues = check_elicitation(asked["requestedSchema"], content)
    if not is_object(content) or issues:
        return ToolError(
            code="input_invalid", message=f"the answer does not fit the form: {'; '.join(issues)}"
        )
    collected = carry["collected"]
    assert isinstance(collected, dict)
    gathered: dict[str, JsonValue] = {**collected, str(asked["key"]): content}
    if len(pending) > 1:
        rest = pending[1:]
        nxt = rest[0]
        assert isinstance(nxt, dict)
        return _ask(nxt, {**carry, "pending": rest, "collected": gathered})
    responses: dict[str, JsonValue] = {
        key: {"action": "accept", "content": value} for key, value in gathered.items()
    }
    state = carry.get("requestState")
    number = carry["round"]
    assert isinstance(number, int)
    return Send(
        round=number,
        input_responses=responses,
        request_state=state if isinstance(state, str) else None,
    )


def _question_from(key: str, request: JsonValue) -> dict[str, JsonValue] | str:
    """Return a server request as a form question, or why lugos does not answer it."""
    fields = request if is_object(request) else {}
    method, params = fields.get("method"), fields.get("params")
    if method != "elicitation/create" or not is_object(params):
        named = method if isinstance(method, str) else "undefined"
        return f"the MCP server asked for {named} ({key}), which lugos does not answer"
    form = {k: params[k] for k in ("mode", "message", "requestedSchema") if k in params}
    parsed = parse_elicitation(form)
    if isinstance(parsed, Invalid):
        issues = "; ".join(issue.message for issue in parsed.issues)
        return f"the MCP server's form is invalid: {issues}"
    elicitation = parsed.value
    return {
        "key": key,
        "message": elicitation.message,
        "requestedSchema": elicitation.requested_schema,
    }


def next_of(result: Mapping[str, JsonValue], round: int, max_rounds: int) -> Step:
    """Return what follows the server's input-required result in round `round`.

    An immediate retry when it asks nothing, else an ask for its first question in key order;
    past `max_rounds`, an error.
    """
    if round + 1 > max_rounds:
        return failed(f"the MCP server asked for input more than {max_rounds} times")
    requests = result.get("inputRequests")
    asked = requests if is_object(requests) else {}
    state = result.get("requestState")
    questions: list[JsonValue] = []
    # The reference's `Object.keys(…).sort()`: UTF-16 code-unit order, not code-point order.
    for key in sorted(asked, key=lambda key: key.encode("utf-16-be", "surrogatepass")):
        question = _question_from(key, asked[key])
        if isinstance(question, str):
            return failed(question)
        questions.append(question)
    if not questions:
        return Send(round=round + 1, request_state=state if isinstance(state, str) else None)
    carry: dict[str, JsonValue] = {"pending": questions, "collected": {}, "round": round + 1}
    if isinstance(state, str):
        carry["requestState"] = state
    first = questions[0]
    assert isinstance(first, dict)
    return _ask(first, carry)
