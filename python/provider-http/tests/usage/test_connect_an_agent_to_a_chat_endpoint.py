# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/connect-an-agent-to-a-chat-endpoint.test.ts
"""Connect an agent to a chat endpoint.

User task: connect an agent to a chat-completions endpoint, with a key the application reads from
its secret store at each request. Guide: docs/guides/provider-http.md, "A complete program".

The endpoint is an in-memory transport passed as `transport`, so the program runs offline. In an
application, leave `transport` out: the adapter then uses `stdlib_transport()`.
"""

import json

from lugos.core import (
    AbortSignal,
    AgentEvent,
    Budget,
    HttpRequest,
    JsonValue,
    RunStarted,
    Tool,
    ToolCalled,
    Usage,
    define_agent,
)
from lugos.provider_http import http_provider
from lugos.testing import OfflineAsyncTestCase

from ..support.chat import DONE, Answer, Endpoint, choice, event, failure

BASE_URL = "https://inference.example.com/v1"

# Your secret store, read at every request. A fake value: never a real key in code.
SECRETS = {"INFERENCE_API_KEY": "fake-key"}


def read_secret(name: str) -> str:
    """Return the secret `name`, or an empty string."""
    return SECRETS.get(name, "")


def stream(*events: str) -> Answer:
    """Return a chat-completions stream of `events`, then `[DONE]`."""
    return Answer(body="".join(events) + DONE)


ORDER_STATUS = Tool[JsonValue](
    name="order_status",
    description="Look up the delivery status of an order by its id.",
    input_schema={"type": "object", "properties": {"orderId": {"type": "string"}}},
    effect="read",
    execute=lambda _input, _ctx: {"orderId": "A-1001", "status": "shipped"},
)


def answer(request: HttpRequest) -> Answer:
    """Answer with a tool call, or with the text once a tool result was sent."""
    body = json.loads(request.body)
    if any(message["role"] == "tool" for message in body["messages"]):
        return stream(
            event(choice({"content": "Order A-1001 "})),
            event(choice({"content": "has shipped."})),
            event(
                {
                    **choice({}, "stop"),
                    "usage": {"prompt_tokens": 150, "completion_tokens": 6},
                }
            ),
        )

    # The tool call arrives in fragments, keyed by index; some servers repeat the usage so far.
    def fragment(call: dict[str, JsonValue]) -> str:
        return event(
            {
                "choices": [{"index": 0, "delta": {"tool_calls": [{"index": 0, **call}]}}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 1},
            }
        )

    return stream(
        fragment({"id": "call_1", "type": "function", "function": {"name": "order_status"}}),
        fragment({"function": {"arguments": '{"orderId":'}}),
        fragment({"function": {"arguments": '"A-1001"}'}}),
        event(
            {
                **choice({}, "tool_calls"),
                "usage": {"prompt_tokens": 100, "completion_tokens": 12},
            }
        ),
    )


class ConnectAnAgentToAChatEndpointTest(OfflineAsyncTestCase):
    """Connect an agent to a chat endpoint."""

    async def test_program(self) -> None:
        """given a chat endpoint, an application key and an agent with one tool, when the agent
        runs, then it calls the tool, answers from its result and sums the usage the endpoint
        reported for both model calls; the retry options apply to each model call of the run; with
        a key the endpoint refuses (401), the run ends with run.error holding the provider error
        after a single request
        """
        endpoint = Endpoint(answer)
        provider = http_provider(
            name="shop-inference",
            base_url=BASE_URL,
            api_key=lambda _signal: read_secret("INFERENCE_API_KEY"),
            transport=endpoint,
        )
        assistant = define_agent(
            name="order-assistant",
            instructions="Answer questions about orders with order_status.",
            model=provider.chat("support-model"),
            tools=[ORDER_STATUS],
            budget=Budget(max_steps=4, max_output_tokens=1_000),
        )

        run = assistant.run("Where is order A-1001?")
        events: list[AgentEvent] = [event async for event in run]
        result = await run.result

        first = events[0]
        assert isinstance(first, RunStarted)
        self.assertEqual(first.model, "shop-inference:support-model")
        called = next(event for event in events if isinstance(event, ToolCalled))
        self.assertEqual(
            (called.call.name, called.call.input), ("order_status", '{"orderId":"A-1001"}')
        )
        self.assertEqual(
            (result.stop_reason, result.output, result.usage),
            ("end", "Order A-1001 has shipped.", Usage(input_tokens=250, output_tokens=18)),
        )
        # Usage holds no total, because lugos only counts what the endpoint reports: an
        # application that wants one (for a quota or a bill) adds input and output tokens itself.
        self.assertEqual(result.usage.input_tokens + result.usage.output_tokens, 268)

        # What went over the wire: the key as a bearer token, the tool, the budget, and usage.
        self.assertEqual(
            [request.url for request in endpoint.requests],
            [f"{BASE_URL}/chat/completions", f"{BASE_URL}/chat/completions"],
        )
        self.assertEqual(
            [request.headers.get("authorization") for request in endpoint.requests],
            ["Bearer fake-key", "Bearer fake-key"],
        )
        sent = endpoint.bodies()
        first_body, second_body = sent
        assert isinstance(first_body, dict) and isinstance(second_body, dict)
        self.assertEqual(
            {key: first_body[key] for key in ("model", "stream", "stream_options", "max_tokens")},
            {
                "model": "support-model",
                "stream": True,
                "stream_options": {"include_usage": True},
                "max_tokens": 1_000,
            },
        )
        self.assertEqual(first_body["tool_choice"], "auto")
        tools = first_body["tools"]
        assert isinstance(tools, list) and isinstance(tools[0], dict)
        function = tools[0]["function"]
        assert isinstance(function, dict)
        self.assertEqual(
            (len(tools), tools[0]["type"], function["name"]), (1, "function", "order_status")
        )
        messages = second_body["messages"]
        assert isinstance(messages, list)
        self.assertEqual(
            messages[-1],
            {
                "role": "tool",
                "tool_call_id": "call_1",
                "content": '{"orderId":"A-1001","status":"shipped"}',
            },
        )

        # The provider options apply to every model call the agent makes: with max_retries and
        # sleep, a 503 before each of the two model calls is retried, and the run ends as before.
        attempts: list[None] = []

        def busy_first(request: HttpRequest) -> Answer:
            attempts.append(None)
            return failure(503, "busy") if len(attempts) % 2 == 1 else answer(request)

        waits: list[float] = []

        async def sleep(ms: float, _signal: AbortSignal) -> None:
            waits.append(ms)

        patient = define_agent(
            name="order-assistant",
            model=http_provider(
                base_url=BASE_URL,
                api_key=lambda _signal: read_secret("INFERENCE_API_KEY"),
                transport=Endpoint(busy_first),
                max_retries=1,
                random=lambda: 0,  # no jitter
                sleep=sleep,
            ).chat("support-model"),
            tools=[ORDER_STATUS],
            budget=Budget(max_steps=4),
        )
        retried = await patient.run("Where is order A-1001?").result
        self.assertEqual(
            (retried.stop_reason, retried.output), ("end", "Order A-1001 has shipped.")
        )
        self.assertEqual(len(attempts), 4)
        self.assertEqual(waits, [500, 500])

        # The error a user meets most: the endpoint refuses the key (401). It is not retried, and
        # the run ends with run.error holding the provider error.
        refusing = Endpoint(
            lambda _request: failure(401, {"error": {"message": "invalid key", "type": "auth"}})
        )
        rejected = define_agent(
            name="order-assistant",
            model=http_provider(
                base_url=BASE_URL, api_key=lambda _signal: "wrong-key", transport=refusing
            ).chat("support-model"),
            budget=Budget(max_steps=2),
        )

        failed = await rejected.run("Where is order A-1001?").result

        self.assertEqual(len(refusing.requests), 1)
        self.assertIsNone(failed.stop_reason)
        assert failed.error is not None
        self.assertEqual(
            (failed.error.name, failed.error.code, failed.error.message),
            ("ProviderError", "provider_error", "invalid key"),
        )
