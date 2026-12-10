# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/usage/ask-the-user-to-fill-a-form.test.ts
"""Task: ask the user to fill a form from the page.

A tool that returns `ToolElicitation(...)` from `execute` (or one that declares `elicitation`)
pauses the run with an elicitation request; the client reads it as an interrupt with reason
`elicitation`, the form in `metadata.lugos.requestedSchema`, and a `responseSchema` describing the
whole answer it sends back, MCP's `ElicitResult`. The README describes the mapping:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
The form never asks for passwords, keys or payment credentials. The `carry` is server state: it
comes back to the tool with the answer and never reaches a frame.
"""

import json
from collections.abc import AsyncIterator, Sequence

from lugos.ag_ui import (
    AguiRequestContext,
    AguiResume,
    AguiStart,
    AguiStartContext,
    agui_handler,
)
from lugos.core import (
    UNSET,
    AbortController,
    Approved,
    Budget,
    Denied,
    Elicitation,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolElicitation,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

CONTACT_FORM: dict[str, JsonValue] = {
    "type": "object",
    "properties": {
        "email": {"type": "string", "format": "email", "title": "Email"},
        "topic": {"type": "string", "enum": ["billing", "access"]},
    },
    "required": ["email", "topic"],
}

Frame = dict[str, JsonValue]


def posted(body: dict[str, JsonValue]) -> HttpRequest:
    """Return the POST a page sends for `body`, on thread-1 with no messages."""
    data: dict[str, JsonValue] = {"threadId": "thread-1", "messages": [], **body}
    return HttpRequest(
        url="http://localhost/agents/support/runs",
        method="POST",
        headers={"content-type": "application/json"},
        body=json.dumps(data).encode(),
    )


async def nothing() -> AsyncIterator[bytes]:
    """Stream an empty body."""
    yield b""


async def frames_of(response: HttpResponse) -> list[Frame]:
    """Read the whole SSE body and parse each `data:` frame."""
    text = b"".join([chunk async for chunk in response.body]).decode()
    frames: list[Frame] = []
    for frame in text.split("\n\n"):
        if frame.startswith("data: "):
            value: JsonValue = json.loads(frame[len("data: ") :])
            assert isinstance(value, dict)
            frames.append(value)
    return frames


class AskTheUserToFillAFormTest(OfflineAsyncTestCase):
    """Asking the user to fill a form."""

    async def test_form(self) -> None:
        """given an agent whose tool asks for a contact form, when the run is served, then
        RUN_FINISHED carries one elicitation interrupt with the message, the form and a
        responseSchema for the answer, and never the carried state; and the answer the page sends
        back reaches the tool with its carried state
        """
        # The server state each ask carried, as the tool received it back with the answer.
        carried: list[JsonValue] = []

        def ask_contact(_input: object, ctx: ToolContext) -> JsonValue | ToolElicitation:
            """Ask for a reply address, keeping the ticket as server state; then return it."""
            if ctx.answer is UNSET:
                return ToolElicitation(
                    elicitation=Elicitation(
                        message="Which address should we reply to?",
                        requested_schema=CONTACT_FORM,
                    ),
                    carry={"ticket": "TICKET-CARRY-7"},
                )
            carried.append(None if ctx.carry is UNSET else ctx.carry)
            return {"action": "accept", "content": ctx.answer}

        tool = Tool[object](
            name="ask_contact",
            description="Asks the user how to reply.",
            input_schema={"type": "object"},
            effect="read",
            execute=ask_contact,
        )
        model = fake_model(
            [
                [
                    ToolCall(call_id="call-ask", name="ask_contact", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="We will reply to ada@example.org."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        )
        asked: list[Interrupted] = []

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="I cannot sign in.")

        def interrupts(events: Sequence[Interrupted], _ctx: AguiRequestContext) -> dict[str, str]:
            asked.extend(events)
            return {event.request.request_id: "2200-01-01T00:00:00.000Z" for event in events}

        # The page answers with an ElicitResult; an accepted form approves with its content.
        def resume(ctx: AguiRequestContext) -> AguiResume | HttpResponse:
            entries = ctx.body.resume or ()
            payload = entries[0].payload if entries else UNSET
            if not asked or not isinstance(payload, dict):
                return HttpResponse(status=400, headers={}, body=nothing())
            event = asked[0]
            # Client input is untrusted: check the form against what it asked for.
            content = payload.get("content")
            form: JsonValue = (
                {"email": str(content["email"]), "topic": str(content["topic"])}
                if isinstance(content, dict) and "email" in content and "topic" in content
                else None
            )
            accepted = payload.get("action") == "accept" and form is not None
            return AguiResume(
                resume=event.state,
                approvals={
                    event.request.request_id: Approved(content=form)
                    if accepted
                    else Denied(action="decline")
                },
            )

        serve = agui_handler(
            agent=define_agent(
                name="support", model=model, tools=[tool], budget=Budget(max_steps=4)
            ),
            start=start,
            interrupts=interrupts,
            resume=resume,
        )
        signal = AbortController().signal

        paused = await frames_of(await serve(posted({"runId": "run-1"}), signal))

        # The carried state stays on the server.
        self.assertNotIn("TICKET-CARRY-7", json.dumps(paused))

        request_id = asked[0].request.request_id
        self.assertEqual(
            paused[-1],
            {
                "type": "RUN_FINISHED",
                "threadId": "thread-1",
                "runId": "run-1",
                "outcome": {
                    "type": "interrupt",
                    "interrupts": [
                        {
                            "id": request_id,
                            "reason": "elicitation",
                            "message": "Which address should we reply to?",
                            "toolCallId": "call-ask",
                            # A generic client builds its answer from this schema, and lugos
                            # accepts it.
                            "responseSchema": {
                                "oneOf": [
                                    {
                                        "type": "object",
                                        "properties": {
                                            "action": {"const": "accept"},
                                            "content": CONTACT_FORM,
                                        },
                                        "required": ["action", "content"],
                                        "additionalProperties": False,
                                    },
                                    {
                                        "type": "object",
                                        "properties": {"action": {"enum": ["decline", "cancel"]}},
                                        "required": ["action"],
                                        "additionalProperties": False,
                                    },
                                ]
                            },
                            "expiresAt": "2200-01-01T00:00:00.000Z",
                            "metadata": {
                                "lugos": {"effect": "read", "requestedSchema": CONTACT_FORM}
                            },
                        }
                    ],
                },
                "metadata": {"lugos": {"stopReason": "interrupted"}},
            },
        )

        answer: JsonValue = {
            "interruptId": request_id,
            "status": "resolved",
            "payload": {
                "action": "accept",
                "content": {"email": "ada@example.org", "topic": "access"},
            },
        }
        answered = await frames_of(
            await serve(posted({"runId": "run-2", "resume": [answer]}), signal)
        )

        result = next(frame for frame in answered if frame["type"] == "TOOL_CALL_RESULT")
        self.assertEqual(
            (result["toolCallId"], result["content"]),
            (
                "call-ask",
                '{"action":"accept","content":{"email":"ada@example.org","topic":"access"}}',
            ),
        )
        self.assertEqual(answered[-1].get("result"), "We will reply to ada@example.org.")
        self.assertEqual(carried, [{"ticket": "TICKET-CARRY-7"}])
        self.assertNotIn("TICKET-CARRY-7", json.dumps(answered))
