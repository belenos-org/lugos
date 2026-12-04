# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/messages.test.ts
"""FR-MSG1 to FR-MSG8, FR-PD3's Messages half and FR-ID2's Messages case.

The Messages model over hand-written cassettes in the Messages API wire format, version 2026-10-21,
and over a recording transport.
"""

import json
from collections.abc import AsyncIterator
from dataclasses import replace

from lugos.core import (
    AbortController,
    AbortSignal,
    AssistantMessage,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    JsonFormat,
    JsonValue,
    LugosConfigError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    NamedTool,
    ProviderDataPart,
    ReportedUsage,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolMessage,
    ToolResult,
    ToolSpec,
    UserMessage,
    define_agent,
)
from lugos.provider_http import HttpProvider, ProviderError, http_provider
from lugos.testing import (
    ModelPortScenario,
    OfflineAsyncTestCase,
    OfflineTestCase,
    deny_network,
    fixed_clock,
    model_port_contract,
    model_port_scenarios,
    record_replay,
    sequential_ids,
)

from ..support.cassettes import BASE_URL, CASSETTES, Recording, cassettes, collect, error_of
from ..support.fixtures import Recorder, read_fixture
from ..support.messages import body, sse, streaming

STREAM = sse(
    [
        {"type": "message_start", "message": {"usage": {"input_tokens": 3}}},
        {
            "type": "message_delta",
            "delta": {"stop_reason": "end_turn"},
            "usage": {"output_tokens": 1},
        },
        {"type": "message_stop"},
    ]
)


def signal() -> AbortSignal:
    """Return a signal that never fires."""
    return AbortController().signal


def provider(transport: Recording, headers: dict[str, str] | None = None) -> HttpProvider:
    """Return provider `p` over `transport`, with a key and optional headers."""
    return http_provider(
        name="p",
        base_url=BASE_URL,
        api_key=lambda _signal: "test-key",
        headers=headers or {},
        transport=transport,
    )


def hello() -> ModelRequest:
    """Return a request with one user text."""
    return ModelRequest(messages=(UserMessage(content=(TextPart(text="Say hello."),)),))


async def drain(model: ModelPort, request: ModelRequest | None = None) -> list[ModelStreamPart]:
    """Return every part of one model call."""
    return await collect(model.stream(request or hello(), signal()))


def over(name: str) -> tuple[ModelPort, Recording]:
    """Return the `messages("m")` model over the cassettes in `test/cassettes/<name>`."""
    transport = cassettes(name)
    return provider(transport).messages("m", max_tokens=512), transport


def finish_of(parts: list[ModelStreamPart]) -> FinishPart:
    """Return the last part, a finish."""
    last = parts[-1]
    assert isinstance(last, FinishPart), last
    return last


class ContractTest(OfflineAsyncTestCase):
    """httpProvider messages contract."""

    async def test_contract(self) -> None:
        """FR-MSG1: given messages('m', { maxTokens: 512 }) over Messages cassettes written for
        the contract scenarios, the tool-call one holding a thinking block before its tool_use,
        when the contract case "${name}" runs, then it passes
        """

        def make(scenario: ModelPortScenario) -> ModelPort:
            name = scenario.name.replace(" ", "-")
            replay = record_replay(CASSETTES / "messages-contract" / name, "replay")
            return http_provider(
                name="p", base_url=BASE_URL, api_key=lambda _signal: "test-key", transport=replay
            ).messages("m", max_tokens=512)

        cases = model_port_contract(make)
        self.assertGreater(len(cases), 0)
        for case in cases:
            with self.subTest(case.name):
                await case.run()

    async def test_id_and_thinking(self) -> None:
        """FR-MSG1: the model's id is p:m, and the tool-call cassette yields its thinking block as
        provider data
        """
        model, _ = over("messages-contract/tool-call-reply")
        self.assertEqual(model.id, "p:m")
        scenario = next(each for each in model_port_scenarios if each.name == "tool-call reply")
        parts = await drain(model, scenario.request)
        self.assertEqual([type(part) for part in parts], [ProviderDataPart, ToolCall, FinishPart])
        self.assertEqual(
            parts[0],
            ProviderDataPart(
                source="messages/p",
                data={
                    "item": {
                        "type": "thinking",
                        "thinking": "The user wants Paris.",
                        "signature": "sig-0",
                    },
                    "text": False,
                    "calls": 0,
                },
            ),
        )


class RequestBodyTest(OfflineAsyncTestCase):
    """FR-MSG2 the request body."""

    async def test_body(self) -> None:
        """FR-MSG2: given two system messages, user text, an assistant tool call, tool results with
        one failure, a named tool choice, a JSON response format, maxOutputTokens 100, temperature
        0.2 and seed 7, when the body is built, then system holds both texts in order, the results
        are tool_result blocks in a user message with is_error on the failure, tool_choice is {
        type: 'tool', name }, output_config.format holds the schema, max_tokens is 100, no
        temperature or seed, and anthropic-version 2026-10-21 and Bearer test-key are sent, the
        version even when the caller's headers set another
        """
        transport = streaming(STREAM)
        schema: dict[str, JsonValue] = {"type": "object", "properties": {"sky": {"type": "string"}}}
        model = provider(transport, {"anthropic-version": "2020-01-01"}).messages(
            "m", max_tokens=512
        )
        await drain(
            model,
            ModelRequest(
                messages=(
                    SystemMessage(content="First."),
                    SystemMessage(content="Second."),
                    UserMessage(content=(TextPart(text="Weather?"),)),
                    AssistantMessage(
                        content=(ToolCall(call_id="toolu_1", name="get_weather", input="not json"),)
                    ),
                    ToolMessage(
                        content=(
                            ToolResult(
                                call_id="toolu_1", name="get_weather", kind="value", output="sunny"
                            ),
                            ToolResult(
                                call_id="toolu_2",
                                name="get_time",
                                kind="error",
                                output={"code": "tool_failed", "message": "down"},
                            ),
                        )
                    ),
                ),
                tools=(
                    ToolSpec(
                        name="get_weather", description="Weather.", input_schema={"type": "object"}
                    ),
                ),
                tool_choice=NamedTool(name="get_weather"),
                response_format=JsonFormat(schema=schema),
                max_output_tokens=100,
                temperature=0.2,
                seed=7,
            ),
        )
        [sent] = transport.sent
        self.assertEqual(
            sent.body,
            {
                "model": "m",
                "system": [{"type": "text", "text": "First."}, {"type": "text", "text": "Second."}],
                "messages": [
                    {"role": "user", "content": [{"type": "text", "text": "Weather?"}]},
                    {
                        "role": "assistant",
                        "content": [
                            {
                                "type": "tool_use",
                                "id": "toolu_1",
                                "name": "get_weather",
                                "input": {},
                            }
                        ],
                    },
                    {
                        "role": "user",
                        "content": [
                            {"type": "tool_result", "tool_use_id": "toolu_1", "content": "sunny"},
                            {
                                "type": "tool_result",
                                "tool_use_id": "toolu_2",
                                "content": '{"code":"tool_failed","message":"down"}',
                                "is_error": True,
                            },
                        ],
                    },
                ],
                "tools": [
                    {
                        "name": "get_weather",
                        "description": "Weather.",
                        "input_schema": {"type": "object"},
                    }
                ],
                "tool_choice": {"type": "tool", "name": "get_weather"},
                "output_config": {"format": {"type": "json_schema", "schema": schema}},
                "max_tokens": 100,
                "stream": True,
            },
        )
        self.assertEqual(sent.headers.get("anthropic-version"), "2026-10-21")
        self.assertEqual(sent.authorization, "Bearer test-key")


class MaxTokensTest(OfflineTestCase):
    """FR-MSG3 maxTokens is required."""

    def test_required(self) -> None:
        """FR-MSG3: given messages('m', {}) and messages('m', { maxTokens: 0.5 }), when the model
        is built, then each throws LugosConfigError
        """
        p = provider(streaming(STREAM))
        for wrong in ("null", "0.5", "0"):
            with self.subTest(wrong), self.assertRaises(LugosConfigError):
                p.messages("m", max_tokens=json.loads(wrong))


class Tapped:
    """A model port that passes another one's parts through, keeping each part."""

    def __init__(self, base: ModelPort) -> None:
        """Wrap `base`."""
        self.base = base
        self.id = base.id
        self.parts: list[ModelStreamPart] = []

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the base model's parts, keeping each one."""
        async for part in self.base.stream(request, signal):
            self.parts.append(part)
            yield part


def tool(name: str, key: str, output: dict[str, JsonValue]) -> Tool[JsonValue]:
    """Return a read tool with one required string property, returning `output`."""
    description = (
        "The current weather in a city."
        if name == "get_weather"
        else "The current time in a time zone."
    )
    return Tool[JsonValue](
        name=name,
        description=description,
        input_schema={"type": "object", "properties": {key: {"type": "string"}}, "required": [key]},
        effect="read",
        execute=lambda _input, _ctx: output,
    )


class ThinkingTest(OfflineAsyncTestCase):
    """FR-MSG4 thinking blocks across a tool loop."""

    async def test_blocks_across_a_tool_loop(self) -> None:
        """FR-MSG4: given a reply with a thinking block, a text block, a redacted_thinking block, a
        tool_use whose partial_json comes in three deltas, a thinking block and a tool_use with no
        delta, when the stream is read and a second step runs, then it yields three provider-data
        parts, a text-delta per delta and two tool-call parts, the second with input {}, and the
        second request sends the blocks back in their order, each thinking block unchanged
        """
        header, expected = read_fixture("messages/blocks-two-steps.jsonl")
        self.assertEqual(
            header["source"], "packages/provider-http/test/acceptance/messages.test.ts"
        )
        scoped = deny_network()
        try:
            transport = cassettes("messages-blocks")
            model = Tapped(provider(transport).messages("m", max_tokens=512))
            agent = define_agent(
                name="weather",
                instructions="You report the weather.",
                model=model,
                tools=[
                    tool("get_weather", "city", {"sky": "clear"}),
                    tool("get_time", "tz", {"time": "12:00"}),
                ],
                budget=Budget(max_steps=3),
                clock=fixed_clock(0),
                ids=sequential_ids(),
            )
            recorder = Recorder()
            result = await recorder.record(agent.run("Weather and time in Paris?"))
            self.assertEqual((result.stop_reason, result.output), ("end", "Clear, 12:00."))
            parts = model.parts
            first = parts[: next(i for i, p in enumerate(parts) if isinstance(p, FinishPart)) + 1]
            self.assertEqual(sum(isinstance(part, ProviderDataPart) for part in first), 3)
            self.assertEqual(
                [part for part in first if isinstance(part, TextDeltaPart)],
                [TextDeltaPart(delta="Check"), TextDeltaPart(delta="ing.")],
            )
            self.assertEqual(
                [part for part in first if isinstance(part, ToolCall)],
                [
                    ToolCall(call_id="toolu_1", name="get_weather", input='{"city": "Paris"}'),
                    ToolCall(call_id="toolu_2", name="get_time", input="{}"),
                ],
            )
            # The cassette holds the second request exactly: it matched, so the order was kept.
            self.assertEqual(len(transport.sent), 2)
            self.assertEqual(scoped.attempts, ())
            # FR-LANG9: the run's events and result equal the event fixture.
            self.assertEqual(recorder.canonical(), expected)
        finally:
            scoped.restore()


class StopReasonsTest(OfflineAsyncTestCase):
    """FR-MSG5 stop reasons."""

    async def test_stop_reasons(self) -> None:
        """FR-MSG5: given cassettes ending with end_turn, stop_sequence, tool_use, max_tokens,
        model_context_window_exceeded, refusal and pause_turn, and one cut before message_stop,
        when each is read, then the finish reasons are stop, stop, tool-calls, length, length,
        content-filter, interrupted with raw pause_turn, and interrupted
        """
        cases = [
            ("end_turn", FinishReason(unified="stop", raw="end_turn")),
            ("stop_sequence", FinishReason(unified="stop", raw="stop_sequence")),
            ("tool_use", FinishReason(unified="tool-calls", raw="tool_use")),
            ("max_tokens", FinishReason(unified="length", raw="max_tokens")),
            (
                "model_context_window_exceeded",
                FinishReason(unified="length", raw="model_context_window_exceeded"),
            ),
            ("refusal", FinishReason(unified="content-filter", raw="refusal")),
            ("pause_turn", FinishReason(unified="interrupted", raw="pause_turn")),
            ("cut", FinishReason(unified="interrupted")),
        ]
        for name, reason in cases:
            with self.subTest(name):
                parts = await drain(over(f"messages-stop/{name}")[0])
                self.assertEqual(finish_of(parts).finish_reason, reason)


class UsageTest(OfflineAsyncTestCase):
    """FR-MSG6 usage."""

    async def test_usage(self) -> None:
        """FR-MSG6: given message_start with input 10, cache creation 20 and cache read 30 and two
        message_delta events with output 5 then 12, and a second cassette whose cache counts are
        null, when each is read, then usage is { inputTokens: 60, outputTokens: 12,
        cachedInputTokens: 30, cacheWriteInputTokens: 20 }, then inputTokens 10 with no cache key
        """
        cached = finish_of(await drain(over("messages-usage/cached")[0])).usage
        self.assertEqual(
            cached,
            ReportedUsage(
                input_tokens=60,
                output_tokens=12,
                cached_input_tokens=30,
                cache_write_input_tokens=20,
            ),
        )
        nulls = finish_of(await drain(over("messages-usage/null")[0])).usage
        self.assertEqual(nulls, ReportedUsage(input_tokens=10, output_tokens=12))


class UsageDetailsTest(OfflineAsyncTestCase):
    """FR-RES5 usage details on the Messages API."""

    async def test_usage_details(self) -> None:
        """FR-RES5: given the cassettes of FR-MSG6 and a Messages stream whose last message_delta
        carries output_tokens 19 and output_tokens_details { thinking_tokens: 7 }, when each stream
        is read, then usage is { inputTokens: 60, outputTokens: 12, cachedInputTokens: 30,
        cacheWriteInputTokens: 20 }, then inputTokens 10 with no cache key, then outputTokens 19
        with reasoningTokens 7
        """
        self.assertEqual(
            finish_of(await drain(over("messages-usage/cached")[0])).usage,
            ReportedUsage(
                input_tokens=60,
                output_tokens=12,
                cached_input_tokens=30,
                cache_write_input_tokens=20,
            ),
        )
        self.assertEqual(
            finish_of(await drain(over("messages-usage/null")[0])).usage,
            ReportedUsage(input_tokens=10, output_tokens=12),
        )
        thinking = finish_of(await drain(over("messages-usage/thinking")[0])).usage
        assert thinking is not None
        self.assertEqual((thinking.output_tokens, thinking.reasoning_tokens), (19, 7))


class IgnoredEventsTest(OfflineAsyncTestCase):
    """FR-MSG7 ignored events and errors."""

    async def test_ignored_events(self) -> None:
        """FR-MSG7: given ping, a citations_delta, an unknown event type, then an error event, when
        the stream is read, then the unknown events give no part and the error event gives one
        error part, last
        """
        parts = await drain(over("messages-noisy")[0])
        self.assertEqual([type(part) for part in parts], [TextDeltaPart, ErrorPart])
        error = error_of(parts[-1])
        assert isinstance(error, ProviderError)
        self.assertEqual((error.provider_code, error.message), ("overloaded_error", "Overloaded"))


class ProviderDataTest(OfflineAsyncTestCase):
    """FR-PD3 and FR-ID2, the Messages model."""

    async def test_own_provider_data(self) -> None:
        """FR-PD3: given an assistant message with provider data from open-responses/p, messages/p
        and other/p, then text and a tool call, when the Messages model of provider p builds its
        body, then it holds only the messages/p block, then the text and the tool call, and no
        well-formed block from messages/q or other/p
        """
        transport = streaming(STREAM)
        thinking: dict[str, JsonValue] = {
            "type": "thinking",
            "thinking": "Look it up.",
            "signature": "sig-9",
        }
        reasoning: JsonValue = {"type": "reasoning", "summary": [], "encrypted_content": "enc-1"}
        await drain(
            provider(transport).messages("m", max_tokens=512),
            replace(
                hello(),
                messages=(
                    UserMessage(content=(TextPart(text="Weather?"),)),
                    AssistantMessage(
                        content=(
                            ProviderDataPart(
                                source="open-responses/p",
                                data={"item": reasoning, "text": False, "calls": 0},
                            ),
                            ProviderDataPart(
                                source="messages/p",
                                data={"item": thinking, "text": False, "calls": 0},
                            ),
                            ProviderDataPart(source="other/p", data={"secret": "x"}),
                            # Well-formed thinking blocks from another endpoint and another
                            # format: only their source keeps them out.
                            ProviderDataPart(
                                source="messages/q",
                                data={
                                    "item": {**thinking, "signature": "sig-q"},
                                    "text": False,
                                    "calls": 0,
                                },
                            ),
                            ProviderDataPart(
                                source="other/p",
                                data={
                                    "item": {**thinking, "signature": "sig-other"},
                                    "text": False,
                                    "calls": 0,
                                },
                            ),
                            TextPart(text="Checking."),
                            ToolCall(
                                call_id="toolu_1", name="get_weather", input='{"city":"Paris"}'
                            ),
                        )
                    ),
                ),
            ),
        )
        messages = body(transport)["messages"]
        assert isinstance(messages, list)
        self.assertEqual(
            messages[1],
            {
                "role": "assistant",
                "content": [
                    thinking,
                    {"type": "text", "text": "Checking."},
                    {
                        "type": "tool_use",
                        "id": "toolu_1",
                        "name": "get_weather",
                        "input": {"city": "Paris"},
                    },
                ],
            },
        )

    async def test_reserved_body_field(self) -> None:
        """FR-ID2: given a Messages model whose body callback returns { top_k: 5 }, when it makes
        a model call, then it ends with one error part carrying a LugosConfigError naming top_k,
        requestSent false, and nothing is sent
        """
        transport = streaming(STREAM)
        parts = await drain(
            provider(transport).messages("m", max_tokens=512, body=lambda _signal: {"top_k": 5})
        )
        self.assertEqual(len(parts), 1)
        [part] = parts
        assert isinstance(part, ErrorPart)
        self.assertIs(part.request_sent, False)
        error = error_of(part)
        self.assertIsInstance(error, LugosConfigError)
        self.assertRegex(str(error), r"\btop_k\b")
        self.assertEqual(transport.sent, [])
        with self.assertRaisesRegex(LugosConfigError, r"\bsystem\b"):
            provider(transport).messages("m", max_tokens=512, body={"system": "x"})


SCHEMA: dict[str, JsonValue] = {"type": "object", "properties": {"sky": {"type": "string"}}}


class OutputConfigTest(OfflineAsyncTestCase):
    """FR-MSG8 output_config through body."""

    async def test_output_config(self) -> None:
        """FR-MSG8: given body { output_config: { effort: 'high' } }, a model call with a JSON
        response format and one without, a static body setting output_config.format, and a body
        callback returning it, when the model is built and called, then the first request's
        output_config holds the effort and lugos's format, the second only the effort, the static
        body throws LugosConfigError naming output_config.format, and the callback ends the model
        call with an error part carrying a LugosConfigError
        """
        transport = streaming(STREAM)
        model = provider(transport).messages(
            "m", max_tokens=512, body={"output_config": {"effort": "high"}}
        )
        await drain(model, replace(hello(), response_format=JsonFormat(schema=SCHEMA)))
        await drain(model)
        self.assertEqual(
            body(transport, 0)["output_config"],
            {"effort": "high", "format": {"type": "json_schema", "schema": SCHEMA}},
        )
        self.assertEqual(body(transport, 1)["output_config"], {"effort": "high"})

        fields: dict[str, JsonValue] = {
            "output_config": {"format": {"type": "json_schema", "schema": SCHEMA}}
        }
        with self.assertRaisesRegex(LugosConfigError, r"output_config\.format"):
            provider(transport).messages("m", max_tokens=512, body=fields)
        late = provider(transport).messages("m", max_tokens=512, body=lambda _signal: fields)
        error = error_of((await drain(late))[-1])
        self.assertIsInstance(error, LugosConfigError)
        self.assertIn("output_config.format", str(error))


class NonObjectOutputConfigTest(OfflineAsyncTestCase):
    """FR-MSG8 a non-object output_config."""

    async def test_non_object(self) -> None:
        """FR-MSG8: given a static body whose output_config is null, a string or an array, and a
        body callback returning output_config null, when the model is built and called with a JSON
        response format, then each static body throws LugosConfigError naming
        output_config.format, and the callback ends the model call with an error part carrying
        one, nothing sent
        """
        transport = streaming(STREAM)
        values: list[JsonValue] = [None, "x", []]
        for value in values:
            with (
                self.subTest(value),
                self.assertRaisesRegex(LugosConfigError, r"output_config\.format"),
            ):
                provider(transport).messages("m", max_tokens=512, body={"output_config": value})
        late = provider(transport).messages(
            "m", max_tokens=512, body=lambda _signal: {"output_config": None}
        )
        parts = await drain(late, replace(hello(), response_format=JsonFormat(schema=SCHEMA)))
        error = error_of(parts[-1])
        self.assertIsInstance(error, LugosConfigError)
        self.assertIn("output_config.format", str(error))
        self.assertEqual(transport.sent, [])
