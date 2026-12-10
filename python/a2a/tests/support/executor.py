# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The test agent's executor, the reference's `test/support/executor.ts`.

It chooses its behaviour from the first word of the message that starts a task, as the TCK's
server does, and records what it saw. Ids and texts it writes are fixed; the task and context ids
are the server's, so tests compare them with what `seen` recorded, never by value.
"""

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass

from lugos.core import JsonValue

from .server import TIMESTAMP, Bus, Executor, JsonObject, RequestContext, as_object

BEHAVIOURS = (
    "tck-complete-task",
    "tck-message-response",
    "tck-input-required",
    "tck-multi-turn",
    "tck-reject-task",
    "tck-fail-task",
    "tck-cancel-task",
    "tck-auth-required",
    "tck-wait",
    "tck-throw",
)

COMPLETE_TEXT = "It is sunny."
"""The text artifact of a completed `tck-complete-task`."""
COMPLETE_DATA: JsonObject = {"temperature": 21, "unit": "celsius"}
"""The data artifact of a completed `tck-complete-task`."""
STATUS_TEXT = {
    "tck-reject-task": "The test agent rejects this task.",
    "tck-fail-task": "The test agent failed.",
    "tck-cancel-task": "The test agent canceled this task.",
    "tck-auth-required": "The test agent needs credentials.",
}
"""The status text of each failing behaviour."""
FAILING_STATE = {
    "tck-reject-task": "TASK_STATE_REJECTED",
    "tck-fail-task": "TASK_STATE_FAILED",
    "tck-cancel-task": "TASK_STATE_CANCELED",
    "tck-auth-required": "TASK_STATE_AUTH_REQUIRED",
}
QUESTIONS = ("Which city?", "Which day?")
"""The questions of `tck-input-required` and `tck-multi-turn`, in order."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Seen:
    """One message the executor received."""

    text: str
    message_id: str
    task_id: str
    context_id: str
    follow_up: bool
    """True when the message continued an existing task."""
    tenant: str | None


def _text_of(message: JsonObject) -> str:
    parts = message.get("parts")
    texts = [as_object(part).get("text") for part in parts] if isinstance(parts, list) else []
    return "\n".join(text for text in texts if isinstance(text, str))


def _behaviour_of(text: str) -> str | None:
    return next((name for name in BEHAVIOURS if text == name or text.startswith(f"{name} ")), None)


class TckExecutor(Executor):
    """The executor of the TCK behaviours; `question` holds the parts of the first question."""

    def __init__(self, question: Sequence[JsonValue] | None = None) -> None:
        """Start with nothing seen."""
        self.seen: list[Seen] = []
        self._question = question
        self._behaviours: dict[str, str | None] = {}
        self._answers: dict[str, list[str]] = {}
        self._waiters: list[asyncio.Future[None]] = []
        self._agent_messages = 0

    def waiting(self) -> "asyncio.Future[None]":
        """Return a future set when the next `tck-wait` message reaches the executor."""
        waiter: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        self._waiters.append(waiter)
        return waiter

    def _agent_message(self, ctx: RequestContext, parts: Sequence[JsonValue]) -> JsonObject:
        self._agent_messages += 1
        return {
            "messageId": f"agent-message-{self._agent_messages}",
            "contextId": ctx.context_id,
            "taskId": ctx.task_id,
            "role": "ROLE_AGENT",
            "parts": list(parts),
        }

    def _status(
        self, ctx: RequestContext, bus: Bus, state: str, parts: Sequence[JsonValue] | None = None
    ) -> None:
        status: JsonObject = {"state": state, "timestamp": TIMESTAMP}
        if parts is not None:
            status["message"] = self._agent_message(ctx, parts)
        bus.statuses.append(status)

    def _complete(self, ctx: RequestContext, bus: Bus, text: str) -> None:
        bus.artifacts.append({"artifactId": "answer", "parts": [{"text": text}]})
        self._status(ctx, bus, "TASK_STATE_COMPLETED")

    async def execute(self, ctx: RequestContext, bus: Bus) -> None:
        """Publish the events of the behaviour the task started with."""
        text = _text_of(ctx.user_message)
        follow_up = ctx.task is not None
        message_id = ctx.user_message.get("messageId")
        self.seen.append(
            Seen(
                text=text,
                message_id=message_id if isinstance(message_id, str) else "",
                task_id=ctx.task_id,
                context_id=ctx.context_id,
                follow_up=follow_up,
                tenant=ctx.tenant,
            )
        )
        if not follow_up:
            self._behaviours[ctx.task_id] = _behaviour_of(text)
        behaviour = self._behaviours.get(ctx.task_id)
        given = [*self._answers.get(ctx.task_id, []), text] if follow_up else []
        self._answers[ctx.task_id] = given

        if behaviour == "tck-message-response":
            self._agent_messages += 1
            bus.message = {
                "messageId": f"agent-message-{self._agent_messages}",
                "contextId": ctx.context_id,
                "role": "ROLE_AGENT",
                "parts": [{"text": COMPLETE_TEXT}, {"data": COMPLETE_DATA}],
            }
            return
        bus.task = ctx.task or {
            "id": ctx.task_id,
            "contextId": ctx.context_id,
            "status": {"state": "TASK_STATE_SUBMITTED", "timestamp": TIMESTAMP},
        }
        if behaviour == "tck-complete-task":
            bus.artifacts.append({"artifactId": "answer", "parts": [{"text": COMPLETE_TEXT}]})
            bus.artifacts.append({"artifactId": "measures", "parts": [{"data": COMPLETE_DATA}]})
            self._status(ctx, bus, "TASK_STATE_COMPLETED")
        elif behaviour == "tck-input-required":
            if not given:
                question = list(self._question or [{"text": QUESTIONS[0]}])
                self._status(ctx, bus, "TASK_STATE_INPUT_REQUIRED", question)
            else:
                self._complete(ctx, bus, f"It is sunny in {given[0]}.")
        elif behaviour == "tck-multi-turn":
            if len(given) < len(QUESTIONS):
                question: list[JsonValue] = [{"text": QUESTIONS[len(given)]}]
                self._status(ctx, bus, "TASK_STATE_INPUT_REQUIRED", question)
            else:
                self._complete(ctx, bus, f"It is sunny in {given[0]} on {given[1]}.")
        elif behaviour in FAILING_STATE:
            state = FAILING_STATE[behaviour]
            self._status(ctx, bus, state, [{"text": STATUS_TEXT[behaviour]}])
        elif behaviour == "tck-wait":
            for waiter in self._waiters:
                if not waiter.done():
                    waiter.set_result(None)
            self._waiters.clear()
            await asyncio.Event().wait()
        elif behaviour == "tck-throw":
            raise RuntimeError("the test agent threw")
        else:
            self._status(
                ctx, bus, "TASK_STATE_FAILED", [{"text": f"No test behaviour for: {text}"}]
            )
