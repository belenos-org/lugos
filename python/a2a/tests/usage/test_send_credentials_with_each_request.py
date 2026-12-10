# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/usage/send-credentials-with-each-request.test.ts
"""Task: send credentials to the remote agent, and rotate them without reconnecting.

Guide: docs/guides/a2a.md, "The steps" (step 2). The `headers` callback is read at each request,
the card's included, so a rotated token is used at once. `A2A-Version` and `Content-Type` are set
by lugos: returning either, in any case, is refused.
"""

import json
from collections.abc import AsyncIterator, Mapping

from lugos.a2a import connect_a2a
from lugos.core import (
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosConfigError,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolResult,
    ToolResultReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

CARD: JsonValue = {
    "name": "weather",
    "supportedInterfaces": [
        {"url": "http://weather.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"}
    ],
}


async def body_of(data: bytes) -> AsyncIterator[bytes]:
    """Stream `data` in one chunk."""
    yield data


def json_response(value: JsonValue) -> HttpResponse:
    """Return `value` as a JSON response."""
    headers = {"content-type": "application/json"}
    return HttpResponse(status=200, headers=headers, body=body_of(json.dumps(value).encode()))


class RemoteAgent:
    """A remote agent that records the `authorization` header of each request."""

    def __init__(self) -> None:
        """Record nothing yet."""
        self.seen: list[tuple[str, str | None]] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the method and authorization, then answer."""
        del signal
        authorization = next(
            (value for name, value in request.headers.items() if name.lower() == "authorization"),
            None,
        )
        self.seen.append((request.method, authorization))
        if request.method == "GET":
            return json_response(CARD)
        sent: JsonValue = json.loads(request.body)
        request_id = sent.get("id") if isinstance(sent, dict) else None
        task: JsonValue = {
            "id": "task-1",
            "contextId": "context-1",
            "status": {"state": "TASK_STATE_COMPLETED"},
            "artifacts": [{"artifactId": "a", "parts": [{"text": "Sunny."}]}],
        }
        return json_response({"jsonrpc": "2.0", "id": request_id, "result": {"task": task}})


async def call_once(tool: Tool[JsonValue]) -> list[ToolResult]:
    """Run an assistant that calls `tool` once: the tool results the model got."""
    agent = define_agent(
        name="assistant",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="weather", input='{"message":"Lyon?"}'),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="Done."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=[tool],
        budget=Budget(max_steps=2),
    )
    return [
        event.result
        async for event in agent.run("Weather in Lyon?")
        if isinstance(event, ToolResultReported)
    ]


class SendCredentialsWithEachRequestTest(OfflineAsyncTestCase):
    """send credentials with each request."""

    async def test_credentials(self) -> None:
        """given a headers callback whose token rotates, when connecting and calling the
        tool twice, then each request carries the token read for it; a callback returning
        A2A-Version or Content-Type is refused with LugosConfigError at connection, and with
        tool_failed when a later read returns one, and nothing is sent
        """
        remote = RemoteAgent()
        reads = [0]

        def rotating() -> Mapping[str, str]:
            reads[0] += 1
            return {"authorization": f"Bearer token-{reads[0]}"}

        connection = await connect_a2a(
            url="http://weather.test", transport=remote, headers=rotating
        )
        await call_once(connection.tool)
        await call_once(connection.tool)
        self.assertEqual(
            remote.seen,
            [
                ("GET", "Bearer token-1"),
                ("POST", "Bearer token-2"),
                ("POST", "Bearer token-3"),
            ],
        )

        # lugos sets A2A-Version and Content-Type itself: a callback returning either is refused.
        for name in ("A2A-Version", "Content-Type", "content-type"):
            refusing = RemoteAgent()

            def reserved(name: str = name) -> Mapping[str, str]:
                return {name: "x"}

            with self.assertRaises(LugosConfigError, msg=name) as caught:
                await connect_a2a(url="http://weather.test", transport=refusing, headers=reserved)
            self.assertIn(name, str(caught.exception), name)
            self.assertEqual(refusing.seen, [])

        # Every read is checked: a reserved header returned later ends that tool call.
        later = RemoteAgent()
        later_reads = [0]

        def headers() -> Mapping[str, str]:
            later_reads[0] += 1
            return {} if later_reads[0] == 1 else {"a2a-version": "0.3"}

        connected = await connect_a2a(url="http://weather.test", transport=later, headers=headers)
        [result, *_] = await call_once(connected.tool)
        self.assertEqual(result.kind, "error")
        output = result.output if isinstance(result.output, dict) else {}
        self.assertEqual(output.get("code"), "tool_failed")
        self.assertIn("a2a-version", str(output.get("message")))
        self.assertEqual([method for method, _ in later.seen], ["GET"])
