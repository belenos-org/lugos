# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/usage/handle-a-failed-remote-task.test.ts
"""Handle a failed remote task.

Task: let the model see why a remote agent could not do its task, and go on.
Guide: docs/guides/a2a.md, "Failure cases". Once connected, every remote failure is a
`tool_failed` value the model receives, naming the task's state with the agent's status text; an
input without a string `message` is `input_invalid` and sends nothing. Nothing raises, and the run
continues to its next step.
"""

import json
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass

from lugos.a2a import connect_a2a
from lugos.core import (
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    TextDeltaPart,
    ToolCall,
    ToolResult,
    ToolResultReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

CARD: dict[str, JsonValue] = {
    "name": "hotels",
    "supportedInterfaces": [
        {"url": "http://hotels.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"},
    ],
}

Answer = Callable[[JsonValue], HttpResponse]
"""What the remote agent answers to the `SendMessage` of JSON-RPC id `id`."""


async def body(data: bytes) -> AsyncIterator[bytes]:
    """Stream `data` in one chunk."""
    yield data


def respond(value: JsonValue | str, status: int = 200) -> HttpResponse:
    """Return a response: `value` as JSON, or as plain text when a string."""
    if isinstance(value, str):
        return HttpResponse(
            status=status, headers={"content-type": "text/plain"}, body=body(value.encode())
        )
    return HttpResponse(
        status=status,
        headers={"content-type": "application/json"},
        body=body(json.dumps(value).encode()),
    )


class RemoteAgent:
    """A remote agent whose every `SendMessage` gets `answer`; how many it received."""

    def __init__(self, answer: Answer) -> None:
        """Answer with `answer`."""
        self.answer = answer
        self.messages = 0

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Serve the card on a GET; answer a SendMessage."""
        del signal
        if request.method == "GET":
            return respond(CARD)
        self.messages += 1
        return self.answer(json.loads(request.body)["id"])


def task_in(state: str) -> Answer:
    """Return an answer: a task in `state`, with the agent's status text."""

    def answer(id: JsonValue) -> HttpResponse:
        status: JsonValue = {
            "state": state,
            "message": {
                "messageId": "s1",
                "role": "ROLE_AGENT",
                "parts": [{"text": "No rooms left."}],
            },
        }
        task: JsonValue = {"id": "task-9", "contextId": "trip-1", "status": status}
        return respond({"jsonrpc": "2.0", "id": id, "result": {"task": task}})

    return answer


@dataclass(frozen=True, slots=True, kw_only=True)
class Asked:
    """The one tool result the model received, and how many messages the agent received."""

    result: ToolResult
    messages: int


class HandleAFailedRemoteTaskTest(OfflineAsyncTestCase):
    """handle a failed remote task."""

    async def ask(self, answer: Answer, input: str = '{"message":"A room in Lyon."}') -> Asked:
        """Run an assistant whose model sends `input` to the tool once: what the result was."""
        remote = RemoteAgent(answer)
        connection = await connect_a2a(url="http://hotels.test", transport=remote)
        agent = define_agent(
            name="travel",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="c1", name="hotels", input=input),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="No room could be booked."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[connection.tool],
            budget=Budget(max_steps=2),
        )
        run = agent.run("Book a room in Lyon.")
        results = [event.result async for event in run if isinstance(event, ToolResultReported)]
        # The run goes on: the model read the failure and answered.
        self.assertEqual((await run.result).stop_reason, "end")
        self.assertEqual(len(results), 1)
        return Asked(result=results[0], messages=remote.messages)

    def assert_error(self, result: ToolResult, code: str, label: str = "") -> None:
        """Assert that `result` is an error with `code`."""
        output = result.output if isinstance(result.output, dict) else {}
        self.assertEqual((result.kind, output.get("code")), ("error", code), label)

    async def test_failures(self) -> None:
        """given a remote task that ends failed, rejected, canceled or needing credentials,
        one still submitted or working, a JSON-RPC error, an HTTP 500, and a model input
        without a string message, when the model calls the tool, then it receives
        tool_failed naming the state with the agent’s status text, the task id, or the
        error, and input_invalid with nothing sent; every run goes on
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        for state in (
            "TASK_STATE_FAILED",
            "TASK_STATE_REJECTED",
            "TASK_STATE_CANCELED",
            # Credentials come through the headers option, never from a person: not a question.
            "TASK_STATE_AUTH_REQUIRED",
        ):
            failed = (await self.ask(task_in(state))).result
            self.assert_error(failed, "tool_failed", state)
            self.assertIn(state, json.dumps(failed.output), state)
            self.assertIn("No rooms left.", json.dumps(failed.output), state)

        # The blocking reply came back before the task finished: nothing is polled.
        for state in ("TASK_STATE_SUBMITTED", "TASK_STATE_WORKING"):
            pending = await self.ask(task_in(state))
            self.assert_error(pending.result, "tool_failed", state)
            self.assertIn("task-9", json.dumps(pending.result.output), state)
            self.assertEqual(pending.messages, 1, state)

        # Protocol and HTTP errors are named.
        not_found = await self.ask(
            lambda id: respond(
                {"jsonrpc": "2.0", "id": id, "error": {"code": -32001, "message": "Task not found"}}
            )
        )
        self.assert_error(not_found.result, "tool_failed")
        self.assertIn("TaskNotFoundError", json.dumps(not_found.result.output))
        broken = await self.ask(lambda _id: respond("upstream exploded", 500))
        self.assert_error(broken.result, "tool_failed")
        self.assertIn("500", json.dumps(broken.result.output))

        # The model's input has no message: nothing is sent.
        invalid = await self.ask(task_in("TASK_STATE_COMPLETED"), '{"city":"Lyon"}')
        self.assert_error(invalid.result, "input_invalid")
        self.assertEqual(invalid.messages, 0)
