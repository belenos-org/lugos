# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/responses.test.ts
"""FR-OR1 and FR-OR3 to FR-OR13: the Open Responses model over hand-written cassettes.

The cassettes are in the Open Responses 2026-04-24 wire format (ADR 0011, sections 1 to 5).
"""

import json
from collections.abc import AsyncIterator, Sequence
from dataclasses import replace

from lugos.core import (
    AbortController,
    AbortSignal,
    AssistantMessage,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    HttpTransport,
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
    ToolChoice,
    ToolMessage,
    ToolResult,
    ToolSpec,
    UserMessage,
    define_agent,
)
from lugos.provider_http import HttpProvider, ProviderError, http_provider
from lugos.testing import (
    OfflineAsyncTestCase,
    deny_network,
    fixed_clock,
    model_port_contract,
    record_replay,
    sequential_ids,
)

from ..support.cassettes import BASE_URL, CASSETTES, Recording, cassettes, collect
from ..support.fixtures import Recorder, read_fixture


def signal() -> AbortSignal:
    """Return a signal that never fires."""
    return AbortController().signal


class Setup:
    """A provider with a recording sleep, over `transport`."""

    def __init__(
        self,
        transport: HttpTransport | None = None,
        *,
        name: str = "openai-compatible",
        api_key: str | None = "test-key",
        keys: list[str] | None = None,
        headers: dict[str, str] | None = None,
        max_tokens_field: str = "max_tokens",
    ) -> None:
        """Build the provider; `keys`, when given, are handed out one per request."""
        self.sleeps: list[float] = []

        async def sleep(ms: float, _signal: AbortSignal) -> None:
            self.sleeps.append(ms)

        def key(_signal: AbortSignal) -> str:
            return (keys.pop(0) if keys else "none") if keys is not None else (api_key or "")

        self.provider: HttpProvider = http_provider(
            base_url=BASE_URL,
            name=name,
            transport=transport,
            api_key=key,
            headers=headers,
            sleep=sleep,
            random=lambda: 0.5,
            max_tokens_field=json.loads(json.dumps(max_tokens_field)),
        )


class Over:
    """The `responses('m')` model over the cassettes in `test/cassettes/<name>`."""

    def __init__(self, name: str, *, keys: list[str] | None = None) -> None:
        """Build the model over a recording transport."""
        self.transport = cassettes(name)
        self.setup = Setup(self.transport, keys=keys)
        self.model = self.setup.provider.responses("m")

    @property
    def sent(self) -> list[dict[str, JsonValue]]:
        """Return the bodies sent."""
        return [body_of(sent.body) for sent in self.transport.sent]


def body_of(body: JsonValue) -> dict[str, JsonValue]:
    """Narrow a request body to a JSON object."""
    assert isinstance(body, dict), body
    return body


def user(text: str) -> UserMessage:
    """Return a user message with one text part."""
    return UserMessage(content=(TextPart(text=text),))


def text_request() -> ModelRequest:
    """Return a system instruction and a user text."""
    return ModelRequest(messages=(SystemMessage(content="You are terse."), user("Say hello.")))


def object_of(key: str) -> dict[str, JsonValue]:
    """Return an object schema with one required string property."""
    return {"type": "object", "properties": {key: {"type": "string"}}, "required": [key]}


TOOLS = (
    ToolSpec(
        name="get_weather",
        description="The current weather in a city.",
        input_schema=object_of("city"),
    ),
    ToolSpec(
        name="get_time",
        description="The current time in a time zone.",
        input_schema=object_of("tz"),
    ),
)


def tools_request() -> ModelRequest:
    """Return a user question with the two tools."""
    return ModelRequest(messages=(user("Weather and time in Paris?"),), tools=TOOLS)


def deltas(*texts: str) -> list[ModelStreamPart]:
    """Return one text-delta part per text."""
    return [TextDeltaPart(delta=text) for text in texts]


def finish(unified: str, raw: str | None = None, usage: ReportedUsage | None = None) -> FinishPart:
    """Return a finish part."""
    reason = FinishReason(unified=json.loads(json.dumps(unified)), raw=raw)
    return FinishPart(finish_reason=reason, usage=usage)


def usage(inputs: int, outputs: int, cached: int = 3, reasoning: int = 2) -> ReportedUsage:
    """Return a usage with the cached and reasoning counts."""
    return ReportedUsage(
        input_tokens=inputs,
        output_tokens=outputs,
        cached_input_tokens=cached,
        reasoning_tokens=reasoning,
    )


TWO_CALLS: list[ModelStreamPart] = [
    *deltas("Let me ", "check."),
    ToolCall(call_id="call_1", name="get_weather", input='{"city":"Paris"}'),
    ToolCall(call_id="call_2", name="get_time", input='{"tz":"CET"}'),
    finish("tool-calls", "completed", usage(80, 30)),
]
"""FR-OR6's first cassette: text, then two tool calls in `output_index` order."""


def error_of(parts: Sequence[ModelStreamPart]) -> ProviderError:
    """Return the one ProviderError of a stream that ends with it."""
    errors = [part for part in parts if isinstance(part, ErrorPart)]
    assert len(errors) == 1 and parts[-1] is errors[0], parts
    error = errors[0].error
    assert isinstance(error, ProviderError), error
    return error


def weather_tool() -> Tool[JsonValue]:
    """Return get_weather, answering clear and 18 degrees."""
    return Tool[JsonValue](
        name="get_weather",
        description="The current weather in a city.",
        input_schema=object_of("city"),
        effect="read",
        execute=lambda _input, _ctx: {"sky": "clear", "temp": 18},
    )


class ResponsesContractTest(OfflineAsyncTestCase):
    """httpProvider responses contract."""

    async def test_contract(self) -> None:
        """FR-OR1: given responses('m') over Open Responses cassettes written for the contract
        scenarios, when the contract case "${name}" runs, then it passes
        """

        def port(scenario_name: str) -> ModelPort:
            directory = CASSETTES / "responses-contract" / scenario_name.replace(" ", "-")
            return http_provider(
                name="p",
                base_url=BASE_URL,
                api_key=lambda _signal: "test-key",
                transport=record_replay(directory, "replay"),
            ).responses("m")

        cases = model_port_contract(lambda scenario: port(scenario.name))
        self.assertGreater(len(cases), 0)
        for case in cases:
            with self.subTest(case.name):
                await case.run()

    def test_id(self) -> None:
        """FR-OR1: given httpProvider({ name: 'p', … }).responses('m'), when its id is read, then
        it is p:m
        """
        self.assertEqual(http_provider(name="p", base_url=BASE_URL).responses("m").id, "p:m")


class ResponsesTest(OfflineAsyncTestCase):
    """httpProvider responses."""

    async def test_history(self) -> None:
        """FR-OR3: given a ModelRequest with a system message, a user message, an assistant
        message with text and two tool calls, a tool message with a value, an error and a denied
        result, then a user message, when the model sends it, then the request is a stateless POST
        to /responses whose input holds the whole history in order, and an assistant message
        holding only tool calls gives no message item
        """
        over = Over("responses-history")
        history = (
            SystemMessage(content="You are terse."),
            user("Weather and time in Paris?"),
            AssistantMessage(
                content=(
                    TextPart(text="Checking."),
                    ToolCall(call_id="call_1", name="get_weather", input='{"city":"Paris"}'),
                    ToolCall(call_id="call_2", name="get_time", input='{"tz":"CET"}'),
                )
            ),
            ToolMessage(
                content=(
                    ToolResult(
                        call_id="call_1",
                        name="get_weather",
                        kind="value",
                        output={"sky": "clear", "temp": 18},
                    ),
                    ToolResult(
                        call_id="call_2",
                        name="get_time",
                        kind="error",
                        output={"code": "tool_failed", "message": "The clock is down."},
                    ),
                    ToolResult(
                        call_id="call_3",
                        name="send",
                        kind="denied",
                        output={"code": "denied", "message": "Not allowed."},
                    ),
                )
            ),
            user("Thanks. And tomorrow?"),
        )
        await collect(over.model.stream(replace(text_request(), messages=history), signal()))
        calls_only = (
            user("Weather?"),
            AssistantMessage(
                content=(ToolCall(call_id="call_4", name="get_weather", input='{"city":"Paris"}'),)
            ),
            ToolMessage(
                content=(
                    ToolResult(call_id="call_4", name="get_weather", kind="value", output="sunny"),
                )
            ),
        )
        await collect(over.model.stream(replace(text_request(), messages=calls_only), signal()))

        self.assertEqual(
            [(sent.url, json.loads(sent.raw) is not None) for sent in over.transport.sent],
            [(f"{BASE_URL}/responses", True), (f"{BASE_URL}/responses", True)],
        )
        first, second = over.sent
        self.assertEqual(
            first,
            {
                "model": "m",
                "stream": True,
                "store": False,
                "input": [
                    {"type": "message", "role": "system", "content": "You are terse."},
                    {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": "Weather and time in Paris?"}],
                    },
                    {
                        "type": "message",
                        "role": "assistant",
                        "content": [{"type": "output_text", "text": "Checking."}],
                    },
                    {
                        "type": "function_call",
                        "call_id": "call_1",
                        "name": "get_weather",
                        "arguments": '{"city":"Paris"}',
                    },
                    {
                        "type": "function_call",
                        "call_id": "call_2",
                        "name": "get_time",
                        "arguments": '{"tz":"CET"}',
                    },
                    {
                        "type": "function_call_output",
                        "call_id": "call_1",
                        "output": '{"sky":"clear","temp":18}',
                    },
                    {
                        "type": "function_call_output",
                        "call_id": "call_2",
                        "output": '{"code":"tool_failed","message":"The clock is down."}',
                    },
                    {
                        "type": "function_call_output",
                        "call_id": "call_3",
                        "output": '{"code":"denied","message":"Not allowed."}',
                    },
                    {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": "Thanks. And tomorrow?"}],
                    },
                ],
            },
        )
        for field in (
            "previous_response_id",
            "conversation",
            "include",
            "background",
            "instructions",
            "stream_options",
            "parallel_tool_calls",
        ):
            self.assertNotIn(field, first)
        self.assertEqual(
            second["input"],
            [
                {
                    "type": "message",
                    "role": "user",
                    "content": [{"type": "input_text", "text": "Weather?"}],
                },
                {
                    "type": "function_call",
                    "call_id": "call_4",
                    "name": "get_weather",
                    "arguments": '{"city":"Paris"}',
                },
                {"type": "function_call_output", "call_id": "call_4", "output": "sunny"},
            ],
        )

    async def test_options(self) -> None:
        """FR-OR4: given requests with two tools and each toolChoice, no tool, a JSON
        responseFormat, maxOutputTokens 8 and temperature 0, seed 7, and a provider built with
        maxTokensField 'max_completion_tokens', when the model sends each, then tools are strict:
        false function tools, tool_choice is mapped, no tool gives no tools or tool_choice, the
        format is text.format json_schema, max_output_tokens is 8 unclamped with temperature 0 and
        no max_tokens or max_completion_tokens, and no body holds seed
        """
        transport = cassettes("responses-options")
        model = Setup(transport).provider.responses("m")
        schema = object_of("city")
        choices: list[ToolChoice] = ["auto", "none", "required", NamedTool(name="get_weather")]
        for choice in choices:
            await collect(model.stream(replace(tools_request(), tool_choice=choice), signal()))
        bare = replace(tools_request(), tools=())
        await collect(model.stream(bare, signal()))
        json_format = replace(bare, response_format=JsonFormat(schema=schema))
        await collect(model.stream(json_format, signal()))
        bounded = replace(bare, max_output_tokens=8, temperature=0)
        await collect(model.stream(bounded, signal()))
        await collect(model.stream(replace(bare, seed=7), signal()))
        completion = Setup(transport, max_tokens_field="max_completion_tokens").provider
        await collect(completion.responses("m").stream(bounded, signal()))

        bodies = [body_of(sent.body) for sent in transport.sent]
        self.assertEqual(len(bodies), 9)
        function_tools = [
            {
                "type": "function",
                "name": "get_weather",
                "description": "The current weather in a city.",
                "parameters": object_of("city"),
                "strict": False,
            },
            {
                "type": "function",
                "name": "get_time",
                "description": "The current time in a time zone.",
                "parameters": object_of("tz"),
                "strict": False,
            },
        ]
        self.assertEqual(
            [[body.get("tools"), body.get("tool_choice")] for body in bodies[:4]],
            [
                [function_tools, "auto"],
                [function_tools, "none"],
                [function_tools, "required"],
                [function_tools, {"type": "function", "name": "get_weather"}],
            ],
        )
        none, as_json, limited, seeded, field = bodies[4:]
        self.assertNotIn("tools", none)
        self.assertNotIn("tool_choice", none)
        self.assertEqual(
            as_json.get("text"),
            {"format": {"type": "json_schema", "name": "output", "schema": schema}},
        )
        for body in (limited, field):
            self.assertEqual(body.get("max_output_tokens"), 8)
            self.assertEqual(body.get("temperature"), 0)
            self.assertNotIn("max_tokens", body)
            self.assertNotIn("max_completion_tokens", body)
        self.assertEqual(seeded, none)
        for body in bodies:
            self.assertNotIn("seed", body)

    async def test_text(self) -> None:
        """FR-OR5: given cassettes streaming three output_text deltas then response.completed with
        usage, with and without a final [DONE], and a response.completed with usage: null, when
        they are streamed, then three text-deltas come out in order, then finish { unified:
        'stop', raw: 'completed' } with usage exactly { inputTokens, outputTokens,
        cachedInputTokens, reasoningTokens }, the same without [DONE], and no usage without usage
        """
        expected = [*deltas("Hello", ", ", "world."), finish("stop", "completed", usage(12, 4))]
        for name in ("responses-text", "responses-text-no-done"):
            with self.subTest(name):
                self.assertEqual(
                    await collect(Over(name).model.stream(text_request(), signal())), expected
                )
        self.assertEqual(
            await collect(Over("responses-usage-null").model.stream(text_request(), signal())),
            [*deltas("Hello", ", ", "world."), finish("stop", "completed")],
        )

    async def test_usage(self) -> None:
        """FR-RES4: given the cassette responses-text, whose terminal usage reports input 12,
        output 4, cached 3 and reasoning 2, when it is streamed, then the finish usage is {
        inputTokens: 12, outputTokens: 4, cachedInputTokens: 3, reasoningTokens: 2 }
        """
        parts = await collect(Over("responses-text").model.stream(text_request(), signal()))
        self.assertEqual(parts[-1], finish("stop", "completed", usage(12, 4)))

    async def test_tool_calls(self) -> None:
        """FR-OR6: given two function_call items whose arguments arrive in deltas, a second
        function call item with no output_item.done before response.incomplete with reason
        max_output_tokens, and a function_call of the terminal output never streamed as an item,
        when they are streamed, then the tool-call parts come out in output_index order with the
        item's call_id, name and arguments byte for byte, the unfinished item is assembled from
        its added event and deltas, the terminal output's call follows the streamed ones, and
        finish follows the tool-call parts emitted
        """
        self.assertEqual(
            await collect(Over("responses-tool-calls").model.stream(tools_request(), signal())),
            TWO_CALLS,
        )
        incomplete = Over("responses-tool-calls-incomplete")
        self.assertEqual(
            await collect(incomplete.model.stream(tools_request(), signal())),
            [
                *deltas("Let me ", "check."),
                ToolCall(call_id="call_1", name="get_weather", input='{"city":"Paris"}'),
                ToolCall(call_id="call_2", name="get_time", input='{"tz":"CE'),
                finish("length", "max_output_tokens", usage(20, 16)),
            ],
        )
        terminal = Over("responses-tool-calls-terminal-output")
        self.assertEqual(
            await collect(terminal.model.stream(tools_request(), signal())),
            [
                ToolCall(call_id="call_1", name="get_weather", input='{"city":"Paris"}'),
                ToolCall(call_id="call_2", name="get_time", input='{"tz":"CET"}'),
                finish("tool-calls", "completed", usage(80, 20)),
            ],
        )

    async def test_terminal_events(self) -> None:
        """FR-OR7: given cassettes ending with response.incomplete whose reason is content_filter
        and other_reason, a body that ends after deltas with no terminal event and a body with
        [DONE] and no terminal event, when they are streamed, then finish is content-filter and
        other with raw the reason, and both bodies without a terminal event give finish {
        unified: 'interrupted' }
        """

        async def finish_of(name: str) -> ModelStreamPart:
            return (await collect(Over(name).model.stream(text_request(), signal())))[-1]

        self.assertEqual(
            await finish_of("responses-content-filter"),
            finish("content-filter", "content_filter", usage(20, 16)),
        )
        self.assertEqual(
            await finish_of("responses-other-reason"),
            finish("other", "other_reason", usage(20, 16)),
        )
        for name in ("responses-eof", "responses-done-no-terminal"):
            with self.subTest(name):
                self.assertEqual(
                    await collect(Over(name).model.stream(text_request(), signal())),
                    [*deltas("Hello", ", wor"), finish("interrupted")],
                )

    async def test_errors(self) -> None:
        """FR-OR8: given an error event then response.failed, an error event whose code is null,
        response.failed alone, a data field that is not JSON, a 429 with Retry-After then a 200
        with keys k1 then k2, and a 400 error envelope, when they are streamed, then each gives
        exactly one error part with nothing after it, a ProviderError with status 200, the
        provider code (or the type for a null code) and message, not retryable; the 429 is
        retried once after the injected sleep with Bearer k1 then Bearer k2 and completes; the 400
        is not retried and gives one error part with requestSent
        """

        async def stream(name: str) -> list[ModelStreamPart]:
            return await collect(Over(name).model.stream(text_request(), signal()))

        def fields(error: ProviderError) -> tuple[int, str | None, str, bool]:
            return error.status, error.provider_code, error.message, error.retryable

        streamed = await stream("responses-error-event")
        self.assertEqual(streamed[:-1], deltas("Hello", ", wor"))
        self.assertEqual(
            fields(error_of(streamed)),
            (200, "model_overloaded", "The model is overloaded.", False),
        )
        self.assertEqual(
            fields(error_of(await stream("responses-error-null-code"))),
            (200, "server_error", "Something went wrong.", False),
        )
        self.assertEqual(
            fields(error_of(await stream("responses-failed"))),
            (200, "model_error", "The model failed.", False),
        )
        invalid = error_of(await stream("responses-invalid-json"))
        self.assertEqual((invalid.status, invalid.retryable), (200, False))

        retried = Over("responses-retry-429", keys=["k1", "k2"])
        parts = await collect(retried.model.stream(text_request(), signal()))
        self.assertEqual(retried.setup.sleeps, [2000])
        self.assertEqual(
            [sent.authorization for sent in retried.transport.sent], ["Bearer k1", "Bearer k2"]
        )
        last = parts[-1]
        assert isinstance(last, FinishPart), last
        self.assertEqual(last.finish_reason, FinishReason(unified="stop", raw="completed"))

        refused = Over("responses-error-400")
        answer = await collect(
            refused.model.stream(replace(text_request(), max_output_tokens=8), signal())
        )
        self.assertEqual(len(refused.transport.sent), 1)
        self.assertEqual(refused.setup.sleeps, [])
        self.assertEqual(len(answer), 1)
        assert isinstance(answer[0], ErrorPart), answer
        self.assertIs(answer[0].request_sent, True)
        self.assertEqual(
            fields(error_of(answer)),
            (400, "invalid_value", "max_output_tokens must be at least 16.", False),
        )

    async def test_noisy(self) -> None:
        """FR-OR9: given FR-OR6's first cassette interleaved with lifecycle, content part, text
        done, annotation, arguments done, reasoning, refusal and slug-prefixed events, when it is
        streamed, then the parts equal those of FR-OR6's first cassette and no part holds the
        refusal's or the reasoning's text
        """
        parts = await collect(Over("responses-noisy").model.stream(tools_request(), signal()))
        self.assertEqual(parts, TWO_CALLS)
        for dropped in ("I will not say that.", "The user wants weather", "Two lookups."):
            self.assertNotIn(dropped, repr(parts))

    async def test_agent(self) -> None:
        """FR-OR10: given an agent with the responses model over cassettes, one tool get_weather,
        a system instruction and a script of two model calls, when it runs, then it ends end with
        the second text, the second request holds the system item, the user message, the
        function_call item and its function_call_output in order with store: false, and
        denyNetwork records 0 attempts
        """
        header, expected = read_fixture("responses/agent-run.jsonl")
        self.assertEqual(
            header.get("source"), "packages/provider-http/test/acceptance/responses.test.ts"
        )
        scoped = deny_network()
        try:
            transport = cassettes("responses-agent")
            agent = define_agent(
                name="weather",
                instructions="You report the weather.",
                model=Setup(transport).provider.responses("m"),
                tools=[weather_tool()],
                budget=Budget(max_steps=3),
                clock=fixed_clock(0),
                ids=sequential_ids(),
            )
            recorder = Recorder()
            result = await recorder.record(agent.run("Weather in Paris?"))

            self.assertEqual((result.stop_reason, result.output), ("end", "It is clear in Paris."))
            self.assertEqual(len(transport.sent), 2)
            second = body_of(transport.sent[1].body)
            self.assertIs(second.get("store"), False)
            self.assertEqual(
                second["input"],
                [
                    {"type": "message", "role": "system", "content": "You report the weather."},
                    {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": "Weather in Paris?"}],
                    },
                    {
                        "type": "function_call",
                        "call_id": "call_1",
                        "name": "get_weather",
                        "arguments": '{"city":"Paris"}',
                    },
                    {
                        "type": "function_call_output",
                        "call_id": "call_1",
                        "output": '{"sky":"clear","temp":18}',
                    },
                ],
            )
            self.assertEqual(scoped.attempts, ())
            # FR-LANG9: the events and the result equal the fixture's lines.
            self.assertEqual(recorder.canonical(), expected)
        finally:
            scoped.restore()

    async def test_abort_and_credentials(self) -> None:
        """FR-OR11: given a responses model whose iteration is broken by an abort after the first
        text-delta, responses(''), the provider built and responses('m', { apiKey }) called with a
        counting fetch, and a per-model apiKey with a provider header, when they are used, then
        the abort rejects with exactly signal.reason and no part follows, responses('') throws
        LugosConfigError, construction calls no fetch, and the request carries the per-model key
        and the provider's header
        """
        model = Over("responses-text").model
        controller = AbortController()
        reason = RuntimeError("user left")
        parts: list[ModelStreamPart] = []
        with self.assertRaises(RuntimeError) as raised:
            async for part in model.stream(text_request(), controller.signal):
                parts.append(part)
                controller.abort(reason)
        self.assertIs(raised.exception, reason)
        self.assertEqual(parts, deltas("Hello"))

        with self.assertRaises(LugosConfigError):
            Setup().provider.responses("")

        counting = Counting(cassettes("responses-text"))
        provider = Setup(counting, headers={"x-tenant": "t1"}).provider
        personal = provider.responses("m", api_key=lambda _signal: "mine")
        self.assertEqual(counting.requests, 0)
        await collect(personal.stream(text_request(), signal()))
        self.assertEqual(counting.requests, 1)
        [sent] = counting.inner.sent
        self.assertEqual(sent.authorization, "Bearer mine")
        self.assertEqual(sent.headers.get("x-tenant"), "t1")


class Counting:
    """A transport that counts its requests and sends them through a recording transport."""

    def __init__(self, inner: Recording) -> None:
        """Wrap `inner`."""
        self.inner = inner
        self.requests = 0

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Count the request, then send it."""
        self.requests += 1
        return await self.inner.send(request, signal)


class Teeing:
    """A model port that passes another one's parts through, keeping them."""

    def __init__(self, base: ModelPort) -> None:
        """Wrap `base`."""
        self.base = base
        self.id = base.id
        self.parts: list[ModelStreamPart] = []

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the base model's parts, keeping each."""
        async for part in self.base.stream(request, signal):
            self.parts.append(part)
            yield part


INCLUDE: dict[str, JsonValue] = {"include": ["reasoning.encrypted_content"]}


async def reasoning_run(
    name: str, *, body: dict[str, JsonValue] | None = None, reasoning_text: bool = False
) -> tuple[str, list[ModelStreamPart], list[dict[str, JsonValue]], JsonValue]:
    """Run an agent over `name`; return its stop reason, its model's parts, bodies and output."""
    transport = cassettes(name)
    base = Setup(transport, name="p").provider.responses(
        "m", body=body, reasoning_text=reasoning_text
    )
    model = Teeing(base)
    agent = define_agent(
        name="weather",
        model=model,
        tools=[weather_tool()],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0),
        ids=sequential_ids(),
    )
    result = await agent.run("Weather in Paris?").result
    bodies = [body_of(sent.body) for sent in transport.sent]
    output = result.output if isinstance(result.output, str) else None
    return str(result.stop_reason), model.parts, bodies, output


def provider_data(parts: Sequence[ModelStreamPart]) -> list[ProviderDataPart]:
    """Return the provider-data parts."""
    return [part for part in parts if isinstance(part, ProviderDataPart)]


WEATHER_QUESTION: JsonValue = {
    "type": "message",
    "role": "user",
    "content": [{"type": "input_text", "text": "Weather in Paris?"}],
}
WEATHER_CALL: JsonValue = {
    "type": "function_call",
    "call_id": "call_1",
    "name": "get_weather",
    "arguments": '{"city":"Paris"}',
}
WEATHER_OUTPUT: JsonValue = {
    "type": "function_call_output",
    "call_id": "call_1",
    "output": '{"sky":"clear","temp":18}',
}


class ReasoningTest(OfflineAsyncTestCase):
    """FR-OR12 reasoning items as provider data."""

    async def test_encrypted(self) -> None:
        """FR-OR12: given a cassette whose output holds a reasoning item with id, summary, content
        and encrypted_content, then a function_call, and a second whose reasoning item has no
        encrypted_content, with body { include: ['reasoning.encrypted_content'] }, when two steps
        run on each, then the first yields one provider-data part from open-responses/p and its
        second request sends { type: 'reasoning', summary, encrypted_content } without id or
        content before the function_call item, its first request holding the include; the second
        yields no provider-data part and sends no reasoning item
        """
        stop, parts, bodies, output = await reasoning_run("responses-reasoning", body=INCLUDE)
        self.assertEqual((stop, output), ("end", "It is clear in Paris."))
        data = provider_data(parts)
        self.assertEqual(len(data), 1)
        self.assertEqual(data[0].source, "open-responses/p")
        self.assertEqual(bodies[0].get("include"), ["reasoning.encrypted_content"])
        self.assertEqual(
            bodies[1]["input"],
            [
                WEATHER_QUESTION,
                {
                    "type": "reasoning",
                    "summary": [{"type": "summary_text", "text": "Look it up."}],
                    "encrypted_content": "enc-abc",
                },
                WEATHER_CALL,
                WEATHER_OUTPUT,
            ],
        )

        stop, parts, bodies, _ = await reasoning_run("responses-reasoning-plain", body=INCLUDE)
        self.assertEqual(stop, "end")
        self.assertEqual(provider_data(parts), [])
        self.assertNotIn("reasoning", json.dumps(bodies[1]["input"]))

    async def test_raw_text(self) -> None:
        """FR-OR13: given a cassette whose reasoning item has raw reasoning_text content, no
        summary and no encrypted_content, then a function_call, when two steps run on a model with
        reasoningText: true, then one provider-data part comes out and the second request sends {
        type: 'reasoning', summary: [], content: [the reasoning_text] }, without id, before the
        function_call item; with reasoningText unset, no provider-data part comes out and no
        reasoning item is sent
        """
        stop, parts, bodies, output = await reasoning_run(
            "responses-reasoning-text", reasoning_text=True
        )
        self.assertEqual((stop, output), ("end", "It is clear in Paris."))
        self.assertEqual(len(provider_data(parts)), 1)
        self.assertNotIn("include", bodies[0])
        self.assertEqual(
            bodies[1]["input"],
            [
                WEATHER_QUESTION,
                {
                    "type": "reasoning",
                    "summary": [],
                    "content": [
                        {
                            "type": "reasoning_text",
                            "text": "The user wants Paris; call get_weather.",
                        }
                    ],
                },
                WEATHER_CALL,
                WEATHER_OUTPUT,
            ],
        )

        off = Setup(cassettes("responses-reasoning-text"), name="p").provider.responses("m")
        request = ModelRequest(messages=(user("Weather in Paris?"),), tools=TOOLS[:1])
        self.assertEqual(provider_data(await collect(off.stream(request, signal()))), [])

    def test_reasoning_text_type(self) -> None:
        """FR-OR13: given reasoningText that is not a boolean, when the model is built, then
        LugosConfigError is thrown
        """
        provider = Setup(cassettes("responses-reasoning-text"), name="p").provider
        with self.assertRaises(LugosConfigError):
            provider.responses("m", reasoning_text=json.loads('"yes"'))
