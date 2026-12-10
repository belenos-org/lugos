# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/provider-http/test/usage/send-a-tool-image-through-a-chat-endpoint.test.ts once
# the pin moves (ADR 0026 §7).
"""Send a tool image through a chat endpoint.

User task: use a tool that returns an image (tool content) with a chat-completions endpoint. A
chat `tool` message holds text only, so the adapter refuses the model call that would carry the
image, before sending it: a `ProviderError` coded `mapping_unsupported`, not retryable and not
charged. The tool has already run. The remedy is a `prepare_model` middleware that sends each
tool content's JSON output alone; the Responses and Messages formats carry the image as it is.

The endpoint is an in-memory transport passed as `transport`, so the program runs offline.
"""

import json
from collections.abc import Sequence

from lugos.core import (
    AgentEvent,
    Budget,
    HttpRequest,
    ImagePart,
    JsonValue,
    Message,
    Middleware,
    PrepareContext,
    PreparedRequest,
    RunFailed,
    RunFinished,
    Tool,
    ToolMessage,
    ToolResult,
    UsageReported,
    define_agent,
    tool_content,
)
from lugos.provider_http import ProviderError, ProviderErrorCode, http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.chat import DONE, Answer, Endpoint, choice, event

DONE_USAGE: JsonValue = {"choices": [], "usage": {"prompt_tokens": 40, "completion_tokens": 5}}


def chat_endpoint() -> Endpoint:
    """Return a chat endpoint that asks for the chart first, then answers."""

    def answer(request: HttpRequest) -> Answer:
        body = json.loads(request.body)
        if any(message["role"] == "tool" for message in body["messages"]):
            text = event(choice({"content": "Sales peak in June."}))
            return Answer(body=text + event(DONE_USAGE) + DONE)
        call: JsonValue = {
            "index": 0,
            "id": "call_1",
            "type": "function",
            "function": {"name": "plot_sales", "arguments": "{}"},
        }
        asked = event(choice({"tool_calls": [call]}, "tool_calls"))
        return Answer(body=asked + event(DONE_USAGE) + DONE)

    return Endpoint(answer)


# A real 1x1 PNG, base64-encoded.
PIXEL = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAC"
    "hwGA60e6kgAAAABJRU5ErkJggg=="
)

PLOT_SALES = Tool[JsonValue](
    name="plot_sales",
    description="Plot the monthly sales as a chart.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda _input, _ctx: tool_content(
        [ImagePart(media_type="image/png", data=PIXEL)], {"peak": "June"}
    ),
)


def output_only(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
    """Send each tool content result to the model as its JSON output alone: the remedy."""

    def view(message: Message) -> Message:
        if not isinstance(message, ToolMessage):
            return message
        return ToolMessage(
            content=tuple(
                ToolResult(call_id=each.call_id, name=each.name, kind="value", output=each.output)
                if each.kind == "content"
                else each
                for each in message.content
            )
        )

    return PreparedRequest(messages=tuple(map(view, request.messages)), tools=request.tools)


async def run(middleware: Sequence[Middleware]) -> tuple[list[AgentEvent], list[JsonValue]]:
    """Run the analyst with `middleware`; return its events and the bodies the endpoint got."""
    endpoint = chat_endpoint()
    provider = http_provider(
        base_url="https://inference.example.com/v1",
        api_key=lambda _signal: "fake-key",
        transport=endpoint,
    )
    analyst = define_agent(
        name="analyst",
        model=provider.chat("vision-model"),
        tools=[PLOT_SALES],
        middleware=middleware,
        budget=Budget(max_steps=2),
    )
    events: list[AgentEvent] = [each async for each in analyst.run("How did sales go?")]
    return events, endpoint.bodies()


class SendAToolImageThroughAChatEndpointTest(OfflineAsyncTestCase):
    """Send a tool image through a chat endpoint."""

    async def test_program(self) -> None:
        """given a tool that returns an image and a chat endpoint, when the agent runs, then the
        second model call is refused before it is sent with mapping_unsupported; with a middleware
        that sends the tool output alone, the run answers
        """
        events, bodies = await run([])
        self.assertEqual(len(bodies), 1)
        last = events[-1]
        assert isinstance(last, RunFailed)
        self.assertEqual(
            (last.error.name, last.error.code), ("ProviderError", "mapping_unsupported")
        )
        # Only the first model call was sent, so only its usage was charged.
        self.assertEqual(len([each for each in events if isinstance(each, UsageReported)]), 1)
        # The code a model port yields for it, before any request.
        code: ProviderErrorCode = "mapping_unsupported"
        error = ProviderError(code=code, status=0, message="refused")
        self.assertFalse(error.retryable)

        events, bodies = await run([Middleware(prepare_model=output_only)])
        self.assertEqual(len(bodies), 2)
        second = bodies[1]
        assert isinstance(second, dict) and isinstance(second["messages"], list)
        self.assertEqual(
            second["messages"][-1],
            {"role": "tool", "tool_call_id": "call_1", "content": '{"peak":"June"}'},
        )
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output="Sales peak in June."))
