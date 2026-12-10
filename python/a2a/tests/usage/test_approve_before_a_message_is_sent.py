# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/usage/approve-before-a-message-is-sent.test.ts
"""Approve before a message is sent.

Task: have a person approve each message before it leaves for the remote agent.
Guide: docs/guides/a2a.md, "A complete program" and "The steps" (steps 3 and 4). lugos sets no
approval policy: `needs_approval` is yours. With it, the model's tool call interrupts the run
before anything is sent; approved, the message goes out. `effect` declares what the remote agent
does when you know better than the default, `external`.
"""

import json
from collections.abc import AsyncIterator

from lugos.a2a import connect_a2a
from lugos.core import (
    AbortSignal,
    Agent,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

CARD: dict[str, JsonValue] = {
    "name": "hotels",
    "supportedInterfaces": [
        {"url": "http://hotels.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"},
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


class HotelAgent:
    """A remote agent that books whatever it is sent, and the texts it received."""

    def __init__(self) -> None:
        """Nothing booked yet."""
        self.booked: list[str] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Serve the card on a GET; book the text of a SendMessage."""
        del signal
        if request.method == "GET":
            return respond(CARD)
        envelope = json.loads(request.body)
        parts = envelope["params"]["message"]["parts"]
        self.booked.append("".join(part["text"] for part in parts))
        task: JsonValue = {
            "id": "task-1",
            "contextId": "trip-1",
            "status": {"state": "TASK_STATE_COMPLETED"},
            "artifacts": [{"artifactId": "b", "parts": [{"text": "Booked."}]}],
        }
        return respond({"jsonrpc": "2.0", "id": envelope["id"], "result": {"task": task}})


def travel(tool: Tool[JsonValue], message: str) -> Agent:
    """Return an assistant whose model sends `message` to the hotels tool once, then answers."""
    return define_agent(
        name="travel",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="hotels", input=json.dumps({"message": message})),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="Done."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        ),
        tools=[tool],
        budget=Budget(max_steps=4),
    )


def books(input: JsonValue, ctx: ToolContext) -> bool:
    """Your policy: a message that books spends money, so a person approves it first."""
    del ctx
    if isinstance(input, dict) and "message" in input:
        return str(input["message"]).startswith("Book")
    return True


class ApproveBeforeAMessageIsSentTest(OfflineAsyncTestCase):
    """approve before a message is sent."""

    async def test_needs_approval(self) -> None:
        """given a tool connected with your needsApproval policy, when the model asks a
        question and then books, then the question goes out at once, the booking waits for
        approval with nothing sent, and once approved it goes out; with effect: read the
        approval request declares read
        """
        remote = HotelAgent()
        connection = await connect_a2a(
            url="http://hotels.test",
            transport=remote,
            needs_approval=books,  # True would ask before every message
        )
        tool = connection.tool
        self.assertEqual(tool.effect, "external")

        # A question: the policy lets it through, and it is sent at once.
        asked = await travel(tool, "Which rooms are free in Lyon?").run("Rooms in Lyon?").result
        self.assertEqual(asked.stop_reason, "end")
        self.assertEqual(remote.booked, ["Which rooms are free in Lyon?"])

        # A booking: the run waits for a person, and nothing is sent.
        agent = travel(tool, "Book a room in Lyon.")
        waiting = await agent.run("Book me a room in Lyon.").result
        self.assertEqual(waiting.stop_reason, "interrupted")
        if waiting.state is None:
            raise AssertionError("an interrupted run carries its state")
        approval = waiting.state.approvals[0]
        self.assertEqual(approval.call.name if approval.call is not None else None, "hotels")
        self.assertEqual(approval.effect, "external")
        self.assertIsNone(approval.elicitation)  # an approval, not a question
        self.assertEqual(len(remote.booked), 1)

        # Approved: the message goes out.
        done = await agent.run(
            resume=waiting.state, approvals={approval.request_id: Approved()}
        ).result
        self.assertEqual(done.stop_reason, "end")
        self.assertEqual(remote.booked, ["Which rooms are free in Lyon?", "Book a room in Lyon."])

        # A remote agent you know only reads: say so with effect, which the request carries.
        lookup = await connect_a2a(
            url="http://hotels.test", transport=remote, effect="read", needs_approval=True
        )
        self.assertEqual(lookup.tool.effect, "read")
        reading = await travel(lookup.tool, "Book a room in Lyon.").run("Lyon?").result
        approvals = reading.state.approvals if reading.state is not None else ()
        self.assertEqual([request.effect for request in approvals], ["read"])
