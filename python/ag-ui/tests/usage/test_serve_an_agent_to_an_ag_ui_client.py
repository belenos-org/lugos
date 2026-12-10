# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/usage/serve-an-agent-to-an-ag-ui-client.test.ts
"""Task: serve an agent to an AG-UI client.

`agui_handler` turns an `HttpRequest` whose body is a `RunAgentInput` into an `HttpResponse` that
streams the run as Server-Sent Events. The guide runs the whole booking flow and a body that is not
JSON; this file shows what a client reads and which bodies are refused:
https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import asyncio
import json
import re
from collections.abc import AsyncIterator
from typing import Literal

from lugos.ag_ui import (
    AguiMessage,
    AguiRequestContext,
    AguiResumeEntry,
    AguiRunInput,
    AguiStart,
    AguiStartContext,
    Serve,
    agui_handler,
)
from lugos.core import (
    AbortController,
    Agent,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


def _lookup_word(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    return {"hits": 2}


lookup: Tool[JsonValue] = Tool(
    name="lookup",
    description="Looks a word up in the dictionary.",
    input_schema={"type": "object"},
    effect="read",
    execute=_lookup_word,
)


def dictionary() -> Agent:
    """Return an agent that looks a word up, then answers; fixed clock and ids keep it stable."""
    return define_agent(
        name="dictionary",
        model=fake_model(
            [
                [
                    TextDeltaPart(delta="Let me look."),
                    ToolCall(call_id="call-1", name="lookup", input='{"word":"lugos"}'),
                    FinishPart(
                        finish_reason=FinishReason(unified="tool-calls"),
                        usage=ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                ],
                [
                    TextDeltaPart(delta="Two entries."),
                    FinishPart(
                        finish_reason=FinishReason(unified="stop"),
                        usage=ReportedUsage(input_tokens=20, output_tokens=3),
                    ),
                ],
            ]
        ),
        tools=[lookup],
        budget=Budget(max_steps=4),
        clock=fixed_clock(0),
        ids=sequential_ids("lugos-"),
    )


async def post(serve: Serve, body: JsonValue | str) -> HttpResponse:
    """Post what a browser posts: a `RunAgentInput` with the client's own thread and run ids."""
    text = body if isinstance(body, str) else json.dumps(body)
    request = HttpRequest(
        url="http://localhost/agents/dictionary/runs",
        method="POST",
        headers={"content-type": "application/json", "accept": "text/event-stream"},
        body=text.encode(),
    )
    return await serve(request, AbortController().signal)


def header(response: HttpResponse, name: str) -> str | None:
    """Return a response header, whatever the case of its name."""
    found = [value for key, value in response.headers.items() if key.lower() == name]
    return found[0] if found else None


async def read_text(response: HttpResponse) -> str:
    """Read the whole body as text."""
    return b"".join([chunk async for chunk in response.body]).decode()


def refusal(status: int, text: str) -> HttpResponse:
    """Return a plain-text answer that refuses the request."""

    async def body() -> AsyncIterator[bytes]:
        yield text.encode()

    return HttpResponse(status=status, headers={"content-type": "text/plain"}, body=body())


QUESTION: dict[str, JsonValue] = {
    "threadId": "thread-1",
    "runId": "run-1",
    "messages": [{"id": "m1", "role": "user", "content": "What does lugos mean?"}],
    "tools": [],
    "context": [],
}


class ServingAnAgentToAnAguiClientTest(OfflineAsyncTestCase):
    """Serve an agent to an AG-UI client."""

    async def test_client_reads_the_stream(self) -> None:
        """given an agent served by aguiHandler, when a client posts a RunAgentInput, then it
        reads an SSE stream of one-line data frames from RUN_STARTED with the client's ids to
        RUN_FINISHED with the answer and the run's total usage
        """

        # `start` chooses the run's input: here the last user message.
        def start(ctx: AguiStartContext) -> AguiStart | HttpResponse:
            users = [message for message in ctx.body.messages if message.role == "user"]
            content = users[-1].fields.get("content") if users else None
            if isinstance(content, str):
                return AguiStart(input=content)
            return refusal(400, "No question.")

        serve = agui_handler(agent=dictionary(), start=start)

        response = await post(serve, QUESTION)

        self.assertEqual(response.status, 200)
        self.assertEqual(header(response, "content-type"), "text/event-stream")
        self.assertEqual(header(response, "cache-control"), "no-cache")
        # Each frame is `data: `, one event's JSON text on one line, then a blank line.
        text = await read_text(response)
        self.assertTrue(text.endswith("\n\n"))
        frames = text[:-2].split("\n\n")
        for frame in frames:
            self.assertRegex(frame, re.compile(r"\Adata: [^\n]+\Z"))
        events: list[JsonValue] = [json.loads(frame[len("data: ") :]) for frame in frames]
        # The interop stage also validates Python's streams against conformance/ag-ui/schema.json
        # with the official client (FR-PRO8).

        # The AG-UI ids are the client's; the lugos run id travels in metadata only.
        self.assertEqual(
            events[0],
            {
                "type": "RUN_STARTED",
                "threadId": "thread-1",
                "runId": "run-1",
                "protocolVersion": "1.0",
                "metadata": {"lugos": {"runId": "lugos-1"}},
            },
        )
        # Each model call's usage is a CUSTOM lugos.usage event; RUN_FINISHED carries the total.
        customs = [
            event["value"]
            for event in events
            if isinstance(event, dict) and event.get("type") == "CUSTOM"
        ]
        self.assertEqual(
            [value.get("usage") if isinstance(value, dict) else None for value in customs],
            [
                {"inputTokens": 10, "outputTokens": 5},
                {"inputTokens": 20, "outputTokens": 3},
            ],
        )
        self.assertEqual(
            events[-1],
            {
                "type": "RUN_FINISHED",
                "threadId": "thread-1",
                "runId": "run-1",
                "outcome": {"type": "success"},
                "result": "Two entries.",
                "usage": [{"inputTokens": 30, "outputTokens": 8}],
                "metadata": {"lugos": {"stopReason": "end"}},
            },
        )

    async def test_refused_bodies(self) -> None:
        """FR-AG7: given bodies that are not JSON or not a RunAgentInput, resume entries sent to a
        handler without a resume hook, and a valid body whose start gives no input, when each is
        posted, then each response is 400 and not an event stream, no model call is made, and
        start and resume are never called for the invalid bodies
        """
        called: list[str] = []
        model = fake_model([])
        agent = define_agent(name="dictionary", model=model, budget=Budget(max_steps=2))

        def start(_ctx: AguiStartContext) -> AguiStart:
            called.append("start")
            return AguiStart(input="Hello")

        def resume(_ctx: AguiRequestContext) -> HttpResponse:
            called.append("resume")
            return refusal(409, "")

        serve = agui_handler(agent=agent, start=start, resume=resume)
        without_thread_id = {key: value for key, value in QUESTION.items() if key != "threadId"}
        without_run_id = {key: value for key, value in QUESTION.items() if key != "runId"}
        without_messages = {key: value for key, value in QUESTION.items() if key != "messages"}
        invalid: list[JsonValue | str] = [
            '{"threadId": "thread-1",',  # not JSON
            [QUESTION],  # not an object
            {**QUESTION, "threadId": ""},  # threadId and runId must be non-empty strings
            without_thread_id,
            without_run_id,
            without_messages,
            {**QUESTION, "messages": "Hello"},
            {**QUESTION, "messages": [{"content": "no role"}]},  # every message needs a role
            {**QUESTION, "resume": [{"status": "resolved"}]},  # a resume entry names its interrupt
            # resolved or cancelled
            {**QUESTION, "resume": [{"interruptId": "request-1", "status": "done"}]},
        ]

        # A handler that does not resume runs refuses resume entries.
        no_resume = agui_handler(agent=agent, start=start)
        resume_entries: JsonValue = {
            **QUESTION,
            "resume": [{"interruptId": "request-1", "status": "resolved"}],
        }

        # A valid body, but start gives the run no input.
        def start_without_input(_ctx: AguiStartContext) -> AguiStart:
            called.append("start without input")
            return AguiStart()

        no_input = agui_handler(agent=agent, start=start_without_input)

        responses = [
            *(await asyncio.gather(*(post(serve, body) for body in invalid))),
            await post(no_resume, resume_entries),
            await post(no_input, QUESTION),
        ]

        for response in responses:
            self.assertEqual(response.status, 400)
            self.assertNotEqual(header(response, "content-type"), "text/event-stream")
        self.assertEqual(called, ["start without input"])
        self.assertEqual(model.requests, ())

    async def test_unknown_keys(self) -> None:
        """given a body with an empty resume list and keys lugos does not know, when it is posted,
        then it starts a new run and start sees the whole body
        """
        seen: list[tuple[AguiRunInput, bool]] = []

        def start(ctx: AguiStartContext) -> AguiStart:
            seen.append((ctx.body, ctx.resuming))
            return AguiStart(input="What does lugos mean?")

        serve = agui_handler(agent=dictionary(), start=start)
        body: dict[str, JsonValue] = {**QUESTION, "resume": [], "forwardedProps": {"tab": 2}}

        response = await post(serve, body)

        self.assertEqual(response.status, 200)
        message: dict[str, JsonValue] = {
            "id": "m1",
            "role": "user",
            "content": "What does lugos mean?",
        }
        self.assertEqual(
            seen,
            [
                (
                    AguiRunInput(
                        thread_id="thread-1",
                        run_id="run-1",
                        messages=(AguiMessage(role="user", fields=message),),
                        resume=(),
                        fields=body,
                    ),
                    False,
                )
            ],
        )
        # The checked body types the fields lugos checked; the rest stays JSON data, unchecked.
        checked = seen[0][0]
        messages: tuple[AguiMessage, ...] = checked.messages
        role: str = messages[0].role
        entries: tuple[AguiResumeEntry, ...] = checked.resume or ()
        statuses: list[Literal["resolved", "cancelled"]] = [entry.status for entry in entries]
        forwarded: JsonValue = checked.fields.get("forwardedProps")
        self.assertEqual((role, statuses, forwarded), ("user", [], {"tab": 2}))
        await read_text(response)
