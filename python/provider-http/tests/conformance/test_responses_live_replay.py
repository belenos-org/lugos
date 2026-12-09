# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/conformance/responses-live-replay.test.ts
"""The live Open Responses session of M7, replayed offline from the cassettes it recorded.

The cassettes are under `test/cassettes/live-m7/`. Each test sends the exact request the live case
sent, so the replay matches it, and asserts what the real server returned: the chat model is
refused on /v1/responses, and gpt-oss-120b accepts a system input item, a tool loop with
function_call_output, a named tool_choice and max_output_tokens below 16.
"""

from collections.abc import AsyncIterator
from dataclasses import replace
from datetime import UTC, datetime

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    JsonValue,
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
    ToolSpec,
    UserMessage,
    define_agent,
)
from lugos.provider_http import HttpProvider, ProviderError, http_provider
from lugos.testing import OfflineAsyncTestCase, fixed_clock, record_replay, sequential_ids

from ..support.cassettes import CASSETTES

BASE_URL = "https://api.scaleway.ai/v1"
MODEL = "gpt-oss-120b"
CHAT_MODEL = "mistral-small-3.2-24b-instruct-2506"
SYSTEM = "You are a terse assistant. Answer in one short sentence."
QUESTION = "What is the weather in Paris?"
WEATHER_SCHEMA: dict[str, JsonValue] = {
    "type": "object",
    "properties": {"city": {"type": "string"}},
    "required": ["city"],
}


def replay_case(name: str) -> HttpProvider:
    """Return a provider over the live cassettes of one case."""
    transport = record_replay(CASSETTES / "live-m7" / name, "replay")
    return http_provider(
        name="scaleway", base_url=BASE_URL, api_key=lambda _signal: "test", transport=transport
    )


async def stream(
    model: ModelPort, *, max_output_tokens: int | None = None, tool_choice: ToolChoice | None = None
) -> list[ModelStreamPart]:
    """Return the parts of the same model call the live case made."""
    tools = (
        ()
        if tool_choice is None
        else (
            ToolSpec(
                name="get_weather",
                description="Gives the weather of a city.",
                input_schema=WEATHER_SCHEMA,
            ),
        )
    )
    request = ModelRequest(
        messages=(
            SystemMessage(content=SYSTEM),
            UserMessage(content=(TextPart(text=QUESTION),)),
        ),
        tools=tools,
        tool_choice=tool_choice or "auto",
        max_output_tokens=max_output_tokens,
        temperature=0,
    )
    return [part async for part in model.stream(request, AbortController().signal)]


def text(parts: list[ModelStreamPart]) -> str:
    """Return the text of the text-delta parts."""
    return "".join(part.delta for part in parts if isinstance(part, TextDeltaPart))


class AtTemperatureZero:
    """A model port that sends every request with temperature 0, as the live case did."""

    def __init__(self, base: ModelPort) -> None:
        """Wrap `base`."""
        self.base = base
        self.id = base.id

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Stream the base model's reply to the request at temperature 0."""
        return self.base.stream(replace(request, temperature=0), signal)


class ResponsesLiveReplayTest(OfflineAsyncTestCase):
    """The live Open Responses session against Scaleway, replayed (M7 Q1)."""

    async def test_route_on_a_chat_model(self) -> None:
        """route on a chat model: the 422 route_not_supported becomes one error part"""
        parts = await stream(replay_case("route-chat-model").responses(CHAT_MODEL))
        self.assertEqual(len(parts), 1)
        [part] = parts
        assert isinstance(part, ErrorPart), part
        self.assertIsInstance(part.error, ProviderError)
        assert isinstance(part.error, ProviderError)
        self.assertIn("is not supported for model", part.error.message)

    async def test_text(self) -> None:
        """text: a system input item and a question give text and finish stop"""
        parts = await stream(replay_case("text").responses(MODEL))
        self.assertIn("Paris", text(parts))
        self.assertEqual(
            parts[-1],
            FinishPart(
                finish_reason=FinishReason(unified="stop", raw="completed"),
                usage=ReportedUsage(
                    input_tokens=93,
                    output_tokens=95,
                    cached_input_tokens=0,
                    cache_write_input_tokens=0,
                    reasoning_tokens=65,
                ),
            ),
        )

    async def test_tool_loop(self) -> None:
        """tool loop: function_call_output is accepted and the agent answers from it"""
        inputs: list[JsonValue] = []

        def weather(input: JsonValue, _ctx: object) -> JsonValue:
            inputs.append(input)
            return {"city": "Paris", "sky": "sunny", "celsius": 21}

        base = replay_case("tool-loop").responses(MODEL)
        agent = define_agent(
            name="live-responses",
            model=AtTemperatureZero(base),
            instructions=f"{SYSTEM} Use the get_weather tool, then answer from its result.",
            tools=[
                Tool[JsonValue](
                    name="get_weather",
                    description="Gives the weather of a city.",
                    input_schema=WEATHER_SCHEMA,
                    effect="read",
                    execute=weather,
                )
            ],
            budget=Budget(max_steps=3, max_output_tokens=300),
            clock=fixed_clock(int(datetime(2026, 12, 2, tzinfo=UTC).timestamp() * 1000)),
            ids=sequential_ids("tool-loop-"),
        )
        result = await agent.run(QUESTION).result
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(inputs, [{"city": "Paris"}])
        # The model separates the number and the unit with a narrow no-break space (U+202F).
        self.assertEqual(result.output, "Paris is sunny and 21\u202f°C.")

    async def test_named_tool_choice(self) -> None:
        """named tool_choice: the named tool is called and the finish is tool-calls"""
        parts = await stream(
            replay_case("tool-choice-named").responses(MODEL),
            tool_choice=NamedTool(name="get_weather"),
        )
        self.assertEqual(
            [part.name for part in parts if isinstance(part, ToolCall)], ["get_weather"]
        )
        last = parts[-1]
        assert isinstance(last, FinishPart), last
        self.assertEqual(last.finish_reason, FinishReason(unified="tool-calls", raw="completed"))

    async def test_max_output_tokens_8(self) -> None:
        """max_output_tokens 8: accepted below 16, and the reply ends with length"""
        parts = await stream(
            replay_case("max-output-tokens-8").responses(MODEL), max_output_tokens=8
        )
        self.assertEqual(
            parts[-1],
            FinishPart(
                finish_reason=FinishReason(unified="length", raw="max_output_tokens"),
                usage=ReportedUsage(
                    input_tokens=93,
                    output_tokens=8,
                    cached_input_tokens=0,
                    cache_write_input_tokens=0,
                    reasoning_tokens=5,
                ),
            ),
        )
