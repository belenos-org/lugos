# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/check-a-model-port-with-the-contract.test.ts
"""Task: check a model adapter you wrote, or a hand-written ModelPort, with model_port_contract.

The cases are runner-agnostic `ContractCase` values: register each with your runner (here, one
test per case and one that runs them all); `run` raises with the rule the port broke. A provider
over HTTP records its cassettes for exactly the requests of `model_port_scenarios`; a port that
passes them runs an agent's tool calls.
"""

import json
from collections.abc import AsyncIterator, Sequence
from dataclasses import fields, replace

from lugos.core import (
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    NamedTool,
    ProviderDataPart,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    define_agent,
    stream_part_to_json,
)
from lugos.testing import (
    ContractCase,
    ModelPortScenario,
    OfflineAsyncTestCase,
    fake_model,
    fixed_clock,
    model_port_contract,
    model_port_scenarios,
    sequential_ids,
)


class HandWritten:
    """Calls the first tool once, with the city it is asked about, then answers in text."""

    id = "hand:written"

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Stream the reply."""
        signal.throw_if_aborted()
        tools = request.tools
        if tools and not any(isinstance(message, ToolMessage) for message in request.messages):
            yield ProviderDataPart(source="hand/written", data={"thought": "a tool is due"})
            yield ToolCall(call_id="call-1", name=tools[0].name, input='{"city":"Paris"}')
            yield FinishPart(finish_reason=FinishReason(unified="tool-calls"))
            return
        yield TextDeltaPart(delta="pong")
        yield FinishPart(
            finish_reason=FinishReason(unified="stop"), usage=ReportedUsage(output_tokens=1)
        )


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Run every case and return the names of those that raised."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class HandWrittenPortTest(OfflineAsyncTestCase):
    """given a hand-written ModelPort, when each contract case is registered as a test, then each
    passes
    """

    async def run_case(self, name: str) -> None:
        """Run the case named `name` against the hand-written port."""
        cases = {case.name: case for case in model_port_contract(lambda _scenario: HandWritten())}
        await cases[name].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        for case in model_port_contract(lambda _scenario: HandWritten()):
            with self.subTest(case.name):
                await case.run()

    async def test_text_ordering(self) -> None:
        """text reply: when the stream completes, its last part is its only finish or error part"""
        await self.run_case(
            "text reply: when the stream completes, its last part is its only finish or error part"
        )

    async def test_tool_call_ordering(self) -> None:
        """tool-call reply: when the stream completes, its last part is its only finish or error
        part
        """
        await self.run_case(
            "tool-call reply: when the stream completes, its last part is its only finish or error"
            " part"
        )

    async def test_tool_call_input(self) -> None:
        """tool-call reply: yields a tool-call part whose input is a string, passed through
        unmodified
        """
        await self.run_case(
            "tool-call reply: yields a tool-call part whose input is a string, passed through"
            " unmodified"
        )

    async def test_abort(self) -> None:
        """abort: with a signal aborted by abort() before the model call, iteration rejects with
        that reason, unwrapped, before any text-delta or tool-call part
        """
        await self.run_case(
            "abort: with a signal aborted by abort() before the model call, iteration rejects with"
            " that reason, unwrapped, before any text-delta or tool-call part"
        )

    async def test_id(self) -> None:
        """id: is a non-empty provider:model string"""
        await self.run_case("id: is a non-empty provider:model string")


class CheckAModelPortTest(OfflineAsyncTestCase):
    """Check a model port with the contract."""

    async def test_hand_written_port(self) -> None:
        """FR-EP3: given a ModelPort written in the test in about 20 lines, importing nothing from
        a provider package, when modelPortContract runs on it and then an agent runs one tool call
        with it, then every case passes and the run ends end
        """
        cases = model_port_contract(lambda _scenario: HandWritten())
        self.assertGreaterEqual(len(cases), 4)
        self.assertEqual(await failing(cases), [])

        asked: list[object] = []

        def execute(input: object, _ctx: ToolContext) -> str:
            asked.append(input)
            return "sunny"

        weather = Tool[object](
            name="get_weather",
            description="Returns the current weather in a city.",
            input_schema={"type": "object", "properties": {"city": {"type": "string"}}},
            effect="read",
            execute=execute,
        )
        agent = define_agent(
            name="a",
            model=HandWritten(),
            tools=[weather],
            budget=Budget(max_steps=3),
            clock=fixed_clock(0),
            ids=sequential_ids(),
        )
        result = await agent.run("Weather in Paris?").result
        self.assertEqual(asked, [{"city": "Paris"}])
        self.assertEqual((result.stop_reason, result.output), ("end", "pong"))

    async def test_fake_model_and_planted_port(self) -> None:
        """FR-A4: given modelPortContract and its fixed scenarios, when it runs against fakeModel
        and against a planted port that emits a part after finish, then fakeModel passes every
        case and the planted port fails the ordering case
        """
        self.assertEqual(
            [scenario.name for scenario in model_port_scenarios], ["text reply", "tool-call reply"]
        )
        self.assertEqual(
            await failing(model_port_contract(lambda scenario: fake_model([scenario.reply]))), []
        )

        late = await failing(
            model_port_contract(
                lambda scenario: fake_model(
                    [(*scenario.reply, TextDeltaPart(delta="late"))], id="planted:after-finish"
                )
            )
        )
        self.assertGreater(len(late), 0)
        self.assertTrue(
            all("its last part is its only finish or error part" in name for name in late)
        )

    async def test_parsing_adapter(self) -> None:
        """given an adapter that parses the tool-call input instead of passing the text through,
        when the contract runs, then only the tool-call case fails, with the rule it broke
        """

        class Parsing:
            id = "acme:parsing"

            def __init__(self, scenario: ModelPortScenario) -> None:
                self.scenario = scenario

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                for part in self.scenario.reply:
                    signal.throw_if_aborted()
                    if isinstance(part, ToolCall):
                        # The bug: the port turns the model's text into an object.
                        yield replace(part, input=json.loads(part.input))
                    else:
                        yield part

        cases = model_port_contract(Parsing)
        failed = await failing(cases)
        self.assertEqual(len(failed), 1)
        self.assertIn("whose input is a string", failed[0])
        tool_case = next(case for case in cases if "whose input is a string" in case.name)
        with self.assertRaisesRegex(
            AssertionError, "tool-call call-1: input is object, not a string"
        ):
            await tool_case.run()

    async def test_scenarios(self) -> None:
        """given the scenarios, when a provider records its cassettes, then each gives a request
        without a signal and a reply that passes every case; the tool-call reply thinks first
        """
        text, tool = model_port_scenarios
        self.assertEqual(text.request.tools, ())
        self.assertEqual(tool.request.tool_choice, NamedTool(name="get_weather"))
        # The forced tool is the one the request offers.
        self.assertEqual([offered.name for offered in tool.request.tools], ["get_weather"])
        self.assertEqual(
            [stream_part_to_json(part)["type"] for part in tool.reply],
            ["provider-data", "tool-call", "finish"],
        )
        # The signal is an argument of each model call, never a field of the request.
        self.assertNotIn("signal", [field.name for field in fields(ModelRequest)])
