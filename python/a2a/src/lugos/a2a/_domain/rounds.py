# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Where a tool call starts (ADR 0011, sections 8 to 10).

Round 0 with the model's message, or, on an approved resume, the next round of the same task
with the person's reply. The carry and the answer come from a stored state the desk may not have
written, so both are checked.
"""

from dataclasses import dataclass

from lugos.core import UNSET, Absent, JsonValue, ToolError

from .card import is_record
from .reply import failed


@dataclass(frozen=True, slots=True, kw_only=True)
class Send:
    """The message a tool call sends: its round, its text, and the task it continues, if any."""

    round: int
    text: str
    task_id: str | None = None
    context_id: str | None = None


def start_of(
    input: JsonValue, carry: JsonValue | Absent, answer: JsonValue | Absent
) -> Send | ToolError:
    """Return the message to send, or why none is sent."""
    message = input.get("message") if is_record(input) else None
    if not isinstance(message, str):
        return ToolError(
            code="input_invalid", message="the input must be an object with a string message"
        )
    if carry is UNSET:
        return Send(round=0, text=message)
    held = carry if is_record(carry) else {}
    task_id, context_id, round = held.get("taskId"), held.get("contextId"), held.get("round")
    if (
        not isinstance(task_id, str)
        or not isinstance(context_id, str)
        or not isinstance(round, int | float)
        or isinstance(round, bool)
        or not float(round).is_integer()
        or not 1 <= round < 2**64  # a larger round is one lugos never wrote (D-56)
    ):
        return failed("the A2A call’s carry is not one lugos wrote")  # noqa: RUF001 (the reference's)
    if not is_record(answer) or list(answer) != ["reply"] or not isinstance(answer["reply"], str):
        return ToolError(
            code="input_invalid", message="the answer must be an object holding only a string reply"
        )
    return Send(round=int(round), text=answer["reply"], task_id=task_id, context_id=context_id)
