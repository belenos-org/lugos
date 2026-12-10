# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/usage/delegate-a-task-to-a-remote-agent.test.ts
"""Delegate a task to a remote agent.

Task: let the model delegate a task to a remote agent and read its reply.
Guide: docs/guides/a2a.md, "A complete program" and "The steps" (step 6). Each tool call sends
one blocking `SendMessage`; a completed task, or a direct message, becomes the tool's value,
which reaches the model in a `tool` part as untrusted content. The remote agent here is a
transport answering `HttpRequest`s in process.
"""

import json
from collections.abc import AsyncIterator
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
    ModelRequest,
    RunResult,
    TextDeltaPart,
    ToolCall,
    ToolResultReported,
    ToolSpec,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

CARD: dict[str, JsonValue] = {
    "name": "weather",
    "description": "Answers questions about the weather.",
    "supportedInterfaces": [
        {
            "url": "http://weather.test/a2a",
            "protocolBinding": "JSONRPC",
            "protocolVersion": "1.0",
            "tenant": "team-blue",  # sent with every message
        },
    ],
}


async def body(data: bytes) -> AsyncIterator[bytes]:
    """Stream `data` in one chunk."""
    yield data


def respond(value: JsonValue) -> HttpResponse:
    """Return a 200 JSON response."""
    return HttpResponse(
        status=200,
        headers={"content-type": "application/json"},
        body=body(json.dumps(value).encode()),
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class Received:
    """What the remote agent received with one `SendMessage`."""

    method: str
    version: str | None
    tenant: JsonValue
    message: dict[str, JsonValue]


class RemoteAgent:
    """A remote agent that answers every `SendMessage` with `result`, and what it received."""

    def __init__(self, result: JsonValue) -> None:
        """Answer with `result`."""
        self.result = result
        self.received: list[Received] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Serve the card on a GET (/.well-known/agent-card.json); answer a SendMessage."""
        del signal
        if request.method == "GET":
            return respond(CARD)
        envelope = json.loads(request.body)
        version = next(
            (value for name, value in request.headers.items() if name.lower() == "a2a-version"),
            None,
        )
        self.received.append(
            Received(
                method=envelope["method"],
                version=version,
                tenant=envelope["params"].get("tenant"),
                message=envelope["params"]["message"],
            )
        )
        return respond({"jsonrpc": "2.0", "id": envelope["id"], "result": self.result})


@dataclass(frozen=True, slots=True, kw_only=True)
class Delegated:
    """The tool's values, the run's result, what the remote agent received, what the model saw."""

    outputs: list[JsonValue]
    result: RunResult
    received: list[Received]
    seen: list[ModelRequest]


async def delegate(result: JsonValue) -> Delegated:
    """Run the assistant over a remote agent answering `result`: the tool's value, and the run."""
    remote = RemoteAgent(result)
    connection = await connect_a2a(url="http://weather.test", transport=remote)
    tool = connection.tool
    # An assistant whose model asks the tool about Lyon once, then answers.
    model = fake_model(
        [
            [
                ToolCall(call_id="c1", name=tool.name, input='{"message":"Lyon today?"}'),
                FinishPart(finish_reason=FinishReason(unified="tool-calls")),
            ],
            [
                TextDeltaPart(delta="Sunny in Lyon."),
                FinishPart(finish_reason=FinishReason(unified="stop")),
            ],
        ]
    )
    agent = define_agent(name="assistant", model=model, tools=[tool], budget=Budget(max_steps=2))
    outputs: list[JsonValue] = []
    run = agent.run("What is the weather in Lyon?")
    async for event in run:
        if isinstance(event, ToolResultReported):
            if event.result.kind != "value":
                raise AssertionError(f"the tool result is {event.result.kind}")
            outputs.append(event.result.output)
    return Delegated(
        outputs=outputs,
        result=await run.result,
        received=remote.received,
        seen=list(model.requests),
    )


class DelegateATaskToARemoteAgentTest(OfflineAsyncTestCase):
    """delegate a task to a remote agent."""

    async def test_completed_task(self) -> None:
        """given a remote agent that completes the task with text, data and file artifacts,
        when the model calls its tool, named and described after the card with one message
        as input, then the model gets the text joined by lines, the data values, the files
        by reference or size, and the task’s ids
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        completed: JsonValue = {
            "task": {
                "id": "task-1",
                "contextId": "context-1",
                "status": {"state": "TASK_STATE_COMPLETED"},
                "artifacts": [
                    {
                        "artifactId": "summary",
                        "parts": [{"text": "Sunny."}, {"text": "Light wind."}],
                    },
                    {
                        "artifactId": "measures",
                        "parts": [{"data": {"temperature": 21, "unit": "celsius"}}],
                    },
                    {
                        "artifactId": "charts",
                        "parts": [
                            {"url": "https://weather.test/lyon.png", "mediaType": "image/png"},
                            # A raw part reaches the model by its decoded size only, never bytes.
                            {
                                "raw": "JVBERi0xLjQ=",
                                "filename": "report.pdf",
                                "mediaType": "application/pdf",
                            },
                        ],
                    },
                ],
            }
        }
        delegated = await delegate(completed)

        # The tool as the model sees it: named after the card, described by it, one message.
        self.assertEqual(
            delegated.seen[0].tools,
            (
                ToolSpec(
                    name="weather",
                    description="Answers questions about the weather.",
                    input_schema={
                        "type": "object",
                        "properties": {
                            "message": {
                                "type": "string",
                                "description": "The message to send to the remote agent",
                            },
                        },
                        "required": ["message"],
                        "additionalProperties": False,
                    },
                ),
            ),
        )

        self.assertEqual(
            delegated.outputs,
            [
                {
                    "text": "Sunny.\nLight wind.",
                    "data": [{"temperature": 21, "unit": "celsius"}],
                    "files": [
                        {"url": "https://weather.test/lyon.png", "mediaType": "image/png"},
                        {"filename": "report.pdf", "mediaType": "application/pdf", "bytes": 8},
                    ],
                    "taskId": "task-1",
                    "contextId": "context-1",
                }
            ],
        )
        self.assertNotIn("JVBERi0xLjQ=", json.dumps(delegated.outputs))
        self.assertEqual(delegated.result.stop_reason, "end")
        self.assertEqual(delegated.result.output, "Sunny in Lyon.")

        # One blocking SendMessage, at A2A 1.0, for the card's tenant, with the model's text.
        [sent] = delegated.received
        self.assertEqual(
            (sent.method, sent.version, sent.tenant), ("SendMessage", "1.0", "team-blue")
        )
        self.assertEqual(sent.message.get("role"), "ROLE_USER")
        self.assertEqual(sent.message.get("parts"), [{"text": "Lyon today?"}])
        # The messageId is the tool call's idempotency key followed by the round, 0 first.
        self.assertRegex(str(sent.message.get("messageId")), r":0$")
        self.assertNotIn("taskId", sent.message)

    async def test_status_or_direct_message(self) -> None:
        """given a completed task without artifacts, or a direct message instead of a task,
        when the model calls the tool, then the value is the status message’s parts, or the
        message’s parts without task ids
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        status = await delegate(
            {
                "task": {
                    "id": "task-2",
                    "contextId": "context-2",
                    "status": {
                        "state": "TASK_STATE_COMPLETED",
                        "message": {
                            "messageId": "m1",
                            "role": "ROLE_AGENT",
                            "parts": [{"text": "Sunny in Lyon."}],
                        },
                    },
                }
            }
        )
        self.assertEqual(
            status.outputs,
            [{"text": "Sunny in Lyon.", "taskId": "task-2", "contextId": "context-2"}],
        )

        # An agent may answer with a message, no task: its parts are the value.
        direct = await delegate(
            {
                "message": {
                    "messageId": "m2",
                    "role": "ROLE_AGENT",
                    "parts": [{"text": "Sunny in Lyon."}, {"data": {"temperature": 21}}],
                }
            }
        )
        self.assertEqual(
            direct.outputs, [{"text": "Sunny in Lyon.", "data": [{"temperature": 21}]}]
        )
