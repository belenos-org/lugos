# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/usage/connect-a-messages-endpoint.test.ts
"""Connect a Messages endpoint.

User task: run an agent on a Messages API endpoint (`POST /messages`, version 2026-10-21), keeping
the model's thinking blocks across a tool loop. `provider.messages(model_id, max_tokens=…)` needs
`max_tokens`: the API requires `max_tokens` and lugos has no default.
Guide: the package README, "Behaviour of messages(model_id, max_tokens=…).stream(request)".
"""

import json
from dataclasses import replace

from lugos.core import (
    UNSET,
    AbortController,
    AssistantMessage,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosConfigError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    NamedTool,
    ReportedUsage,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolChoice,
    ToolMessage,
    ToolResult,
    ToolSpec,
    UserMessage,
    define_agent,
)
from lugos.provider_http import ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase

from ..support.cassettes import Recording, collect, error_of
from ..support.messages import block, body, sse, start, stop, streaming

BASE_URL = "https://inference.example.com/v1"


def model_streaming(events: list[JsonValue]) -> tuple[ModelPort, Recording]:
    """Return a Messages model whose endpoint streams `events`, and its recording transport."""
    transport = streaming(sse(events))
    model = http_provider(name="p", base_url=BASE_URL, transport=transport).messages(
        "m", max_tokens=512
    )
    return model, transport


def question(text: str = "Hi") -> ModelRequest:
    """Return a request with one user text."""
    return ModelRequest(messages=(UserMessage(content=(TextPart(text=text),)),))


async def drain(model: ModelPort, request: ModelRequest) -> list[ModelStreamPart]:
    """Return every part of one model call."""
    return await collect(model.stream(request, AbortController().signal))


def failing(_input: JsonValue, _ctx: object) -> JsonValue:
    """Fail as a tool whose clock is down."""
    raise RuntimeError("clock unavailable")


class ConnectAMessagesEndpointTest(OfflineAsyncTestCase):
    """Connect a Messages endpoint."""

    async def test_agent_tool_loop(self) -> None:
        """given an agent with two tools, one failing, and a model that thinks before each tool
        call, when the agent runs, then the thinking blocks go back unchanged in their place, the
        failure goes back as is_error, and the usage counts cache reads
        """
        first = sse(
            [
                start(
                    {
                        "input_tokens": 10,
                        "cache_creation_input_tokens": 20,
                        "cache_read_input_tokens": 30,
                        "output_tokens": 1,
                    }
                ),
                *block(
                    0,
                    {"type": "thinking", "thinking": ""},
                    {"type": "thinking_delta", "thinking": "Weather first."},
                    {"type": "signature_delta", "signature": "sig-1"},
                ),
                *block(
                    1, {"type": "text", "text": ""}, {"type": "text_delta", "text": "Checking."}
                ),
                {"type": "ping"},
                *block(
                    2,
                    {"type": "tool_use", "id": "toolu_1", "name": "weather", "input": {}},
                    {"type": "input_json_delta", "partial_json": '{"city"'},
                    {"type": "input_json_delta", "partial_json": ': "Par'},
                    {"type": "input_json_delta", "partial_json": 'is"}'},
                ),
                *block(3, {"type": "redacted_thinking", "data": "redacted-1"}),
                *block(4, {"type": "tool_use", "id": "toolu_2", "name": "time", "input": {}}),
                {
                    "type": "message_delta",
                    "delta": {"stop_reason": "tool_use"},
                    "usage": {"output_tokens": 5},
                },
                *stop("tool_use", 12),
            ]
        )
        second = sse(
            [
                start(
                    {
                        "input_tokens": 100,
                        "cache_creation_input_tokens": None,
                        "cache_read_input_tokens": None,
                    }
                ),
                *block(0, {"type": "text", "text": ""}, {"type": "text_delta", "text": "Clear."}),
                *stop("end_turn", 3),
            ]
        )
        transport = streaming(first, second)
        weather = Tool[JsonValue](
            name="weather",
            description="The weather in a city.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda _input, _ctx: {"sky": "clear"},
        )
        time = Tool[JsonValue](
            name="time",
            description="The time in a time zone.",
            input_schema={"type": "object"},
            effect="read",
            execute=failing,
        )
        provider = http_provider(
            name="p",
            base_url=BASE_URL,
            api_key=lambda _signal: "fake-key",
            # The version is the wire format: the adapter sets it after your headers.
            headers={"anthropic-version": "2023-06-01"},
            transport=transport,
        )
        agent = define_agent(
            name="weather",
            instructions="You report the weather.",
            model=provider.messages("m", max_tokens=512),
            tools=[weather, time],
            budget=Budget(max_steps=3, max_output_tokens=400),
        )

        result = await agent.run("Weather and time in Paris?").result

        self.assertEqual((result.stop_reason, result.output), ("end", "Clear."))
        self.assertEqual((result.usage.input_tokens, result.usage.output_tokens), (160, 15))
        self.assertEqual(
            [
                (sent.headers.get("anthropic-version"), sent.authorization)
                for sent in transport.sent
            ],
            [("2026-10-21", "Bearer fake-key"), ("2026-10-21", "Bearer fake-key")],
        )
        sent = body(transport, 0)
        self.assertEqual(
            {key: sent[key] for key in ("model", "system", "messages", "tool_choice")},
            {
                "model": "m",
                "system": [{"type": "text", "text": "You report the weather."}],
                "messages": [
                    {
                        "role": "user",
                        "content": [{"type": "text", "text": "Weather and time in Paris?"}],
                    }
                ],
                "tool_choice": {"type": "auto"},
            },
        )
        tools = sent["tools"]
        assert isinstance(tools, list) and isinstance(tools[1], dict)
        self.assertEqual(
            tools[0],
            {
                "name": "weather",
                "description": "The weather in a city.",
                "input_schema": {"type": "object"},
            },
        )
        self.assertEqual(tools[1]["name"], "time")
        self.assertEqual(sent["max_tokens"], 400)  # the budget left, smaller than max_tokens
        self.assertEqual(sent["stream"], True)
        self.assertNotIn("temperature", sent)
        messages = body(transport, 1)["messages"]
        assert isinstance(messages, list) and isinstance(messages[2], dict)
        self.assertEqual(
            messages[1],
            {
                "role": "assistant",
                "content": [
                    {"type": "thinking", "thinking": "Weather first.", "signature": "sig-1"},
                    {"type": "text", "text": "Checking."},
                    {
                        "type": "tool_use",
                        "id": "toolu_1",
                        "name": "weather",
                        "input": {"city": "Paris"},
                    },
                    {"type": "redacted_thinking", "data": "redacted-1"},
                    {"type": "tool_use", "id": "toolu_2", "name": "time", "input": {}},
                ],
            },
        )
        results = messages[2]["content"]
        assert isinstance(results, list) and isinstance(results[1], dict)
        self.assertEqual(
            results[0],
            {"type": "tool_result", "tool_use_id": "toolu_1", "content": '{"sky":"clear"}'},
        )
        self.assertEqual((results[1]["tool_use_id"], results[1]["is_error"]), ("toolu_2", True))

    async def test_system_and_tool_choices(self) -> None:
        """given two system messages, each tool choice and an output limit above maxTokens, when
        requests are sent, then the system texts join in order, required becomes any, a named tool
        becomes a tool choice, and max_tokens stays maxTokens
        """
        model, transport = model_streaming(stop("end_turn"))
        tools = (ToolSpec(name="f", description="d", input_schema={"type": "object"}),)
        choices: list[ToolChoice] = ["auto", "none", "required", NamedTool(name="f")]
        for tool_choice in choices:
            await drain(
                model,
                replace(
                    question(),
                    messages=(
                        SystemMessage(content="One."),
                        SystemMessage(content="Two."),
                        *question().messages,
                    ),
                    tools=tools,
                    tool_choice=tool_choice,
                    max_output_tokens=1_000,
                ),
            )

        self.assertEqual(
            body(transport, 0)["system"],
            [{"type": "text", "text": "One."}, {"type": "text", "text": "Two."}],
        )
        self.assertEqual(
            [body(transport, index)["tool_choice"] for index in range(4)],
            [{"type": "auto"}, {"type": "none"}, {"type": "any"}, {"type": "tool", "name": "f"}],
        )
        self.assertEqual([body(transport, index)["max_tokens"] for index in range(4)], [512] * 4)

    async def test_inputs_as_objects(self) -> None:
        """given a history whose tool call input is not a JSON object, and a reply whose tool_use
        block has no input delta, when the model call runs, then the history sends the input as {}
        and the reply yields the tool call with input {}
        """
        model, transport = model_streaming(
            [
                *block(0, {"type": "tool_use", "id": "toolu_9", "name": "now", "input": {}}),
                *stop("tool_use"),
            ]
        )

        parts = await drain(
            model,
            replace(
                question(),
                messages=(
                    *question().messages,
                    AssistantMessage(content=(ToolCall(call_id="toolu_1", name="f", input="[1]"),)),
                    ToolMessage(
                        content=(
                            ToolResult(call_id="toolu_1", name="f", kind="value", output="ok"),
                        )
                    ),
                ),
            ),
        )

        self.assertEqual(
            body(transport)["messages"],
            [
                {"role": "user", "content": [{"type": "text", "text": "Hi"}]},
                {
                    "role": "assistant",
                    "content": [{"type": "tool_use", "id": "toolu_1", "name": "f", "input": {}}],
                },
                {
                    "role": "user",
                    "content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "ok"}],
                },
            ],
        )
        self.assertEqual(parts[0], ToolCall(call_id="toolu_9", name="now", input="{}"))

    async def test_stop_reasons(self) -> None:
        """given each stop reason, when the reply is read, then finish holds the unified reason and
        the raw one; pause_turn and a stream cut before message_stop are interrupted
        """
        cases = [
            ("end_turn", "stop"),
            ("stop_sequence", "stop"),
            ("tool_use", "tool-calls"),
            ("max_tokens", "length"),
            ("model_context_window_exceeded", "length"),
            ("refusal", "content-filter"),
            ("pause_turn", "interrupted"),
            ("something_new", "other"),
        ]
        for raw, unified in cases:
            with self.subTest(raw):
                parts = await drain(model_streaming(stop(raw))[0], question())
                last = parts[-1]
                assert isinstance(last, FinishPart), last
                self.assertEqual(
                    (last.finish_reason.unified, last.finish_reason.raw), (unified, raw)
                )
        cut = await drain(
            model_streaming(
                [
                    start({"input_tokens": 3}),
                    *block(0, {"type": "text", "text": ""}, {"type": "text_delta", "text": "Hel"}),
                ]
            )[0],
            question(),
        )
        self.assertEqual(
            cut,
            [
                TextDeltaPart(delta="Hel"),
                FinishPart(
                    finish_reason=FinishReason(unified="interrupted"),
                    usage=ReportedUsage(input_tokens=3),
                ),
            ],
        )

    async def test_pause_turn(self) -> None:
        """given a reply paused with pause_turn, when an agent runs, then the run ends with
        run.error model_incomplete instead of taking the paused reply as the answer
        """
        model, _ = model_streaming(
            [
                *block(
                    0, {"type": "text", "text": ""}, {"type": "text_delta", "text": "Let me search"}
                ),
                *stop("pause_turn"),
            ]
        )
        agent = define_agent(name="assistant", model=model, budget=Budget(max_steps=2))

        result = await agent.run("Find it.").result

        self.assertIs(result.output, UNSET)
        assert result.error is not None
        self.assertEqual(result.error.code, "model_incomplete")

    async def test_unknown_events_and_error(self) -> None:
        """given ping, citations and unknown events then an error event, when the reply is read,
        then the unknown events give no part and the error ends the stream with one error part
        holding a ProviderError
        """
        parts = await drain(
            model_streaming(
                [
                    {"type": "ping"},
                    *block(
                        0,
                        {"type": "text", "text": ""},
                        {"type": "citations_delta", "citation": {}},
                        {"type": "text_delta", "text": "Hi"},
                    ),
                    {"type": "a_future_event"},
                    {
                        "type": "error",
                        "error": {"type": "overloaded_error", "message": "Overloaded"},
                    },
                    *stop("end_turn"),
                ]
            )[0],
            question(),
        )

        self.assertEqual(len(parts), 2)
        self.assertEqual(parts[0], TextDeltaPart(delta="Hi"))
        error = error_of(parts[1])
        assert isinstance(error, ProviderError)
        self.assertEqual((error.provider_code, error.message), ("overloaded_error", "Overloaded"))


class MaxTokensTest(OfflineTestCase):
    """Connect a Messages endpoint: the required output limit."""

    def test_max_tokens_required(self) -> None:
        """given no maxTokens, or one that is not a positive integer, when the model is built, then
        it throws LugosConfigError
        """
        provider = http_provider(base_url=BASE_URL)
        for max_tokens in ("null", "0", "0.5", "-1"):
            with self.subTest(max_tokens), self.assertRaises(LugosConfigError):
                provider.messages("m", max_tokens=json.loads(max_tokens))
