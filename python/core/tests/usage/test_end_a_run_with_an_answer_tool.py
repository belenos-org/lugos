# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/end-a-run-with-an-answer-tool.test.ts
"""End a run with an answer tool.

Task: make the model answer through a tool: `end_on` names the end tool, whose returned value
ends the run as `result.output`. The run is then in tool-only mode: every request requires a
tool call by default, no text reaches the events, and a reply without a tool call is an error.
Guide: packages/core/README.md, API surface, `AgentConfig.toolChoice`, `endOn`, `streamText`.
"""

from collections.abc import AsyncIterable, AsyncIterator, Sequence
from typing import Literal

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    Budget,
    Decision,
    Deny,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosConfigError,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    NamedTool,
    OutputSchema,
    Proceed,
    ReportedUsage,
    RunFailed,
    RunFinished,
    StepContext,
    TextDelta,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolChoice,
    ToolMessage,
    ToolResult,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A model port that answers each model call with the next scripted turn."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns and record every request."""
        self.id = "test:scripted"
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the parts of the next turn."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


FINISH = FinishPart(
    finish_reason=FinishReason(unified="tool-calls"),
    usage=ReportedUsage(input_tokens=10, output_tokens=5),
)


def calls(*called: tuple[str, str, str]) -> list[ModelStreamPart]:
    """Return a reply with some text, then the given (call id, name, input) tool calls."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta="Let me see.")]
    parts.extend(
        ToolCall(call_id=call_id, name=name, input=input) for call_id, name, input in called
    )
    parts.append(FINISH)
    return parts


search = Tool[JsonValue](
    name="search",
    description="Search the knowledge base.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda input, ctx: {"passages": ["lugos is a small TypeScript SDK for agents."]},
)
answer = Tool[JsonValue](
    name="answer",
    description="Give the final answer as a card.",
    input_schema={
        "type": "object",
        "properties": {"text": {"type": "string"}},
        "required": ["text"],
    },
    effect="read",
    execute=lambda input, ctx: {"card": input},
)


async def events_of(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


class EndARunWithAnAnswerToolTest(OfflineAsyncTestCase):
    """End a run with an answer tool."""

    async def test_answer_tool_value_is_the_output(self) -> None:
        """given endOn: 'answer', when the model searches then calls answer, then every request
        requires a tool call, no text is emitted and the answer tool's value is the output
        """
        model = ScriptedModel(
            [calls(("c1", "search", "{}")), calls(("c2", "answer", '{"text":"A small SDK."}'))]
        )
        agent = define_agent(
            name="reader",
            model=model,
            tools=[search, answer],
            end_on="answer",
            budget=Budget(max_steps=4),
        )

        run = agent.run("What is lugos?")
        events = await events_of(run)
        result = await run.result

        required: ToolChoice = "required"
        self.assertEqual([request.tool_choice for request in model.requests], [required, required])
        self.assertFalse(any(isinstance(event, TextDelta) for event in events))
        self.assertEqual(
            events[-1],
            RunFinished(stop_reason="end", output={"card": {"text": "A small SDK."}}),
        )
        self.assertEqual(result.output, {"card": {"text": "A small SDK."}})

    async def test_later_answer_gives_the_output(self) -> None:
        """given a reply that calls answer twice, when both return, then the later tool call in
        reply order gives the output
        """
        model = ScriptedModel(
            [calls(("c1", "answer", '{"text":"draft"}'), ("c2", "answer", '{"text":"final"}'))]
        )
        agent = define_agent(
            name="reader",
            model=model,
            tools=[answer],
            end_on="answer",
            budget=Budget(max_steps=2),
        )

        self.assertEqual((await agent.run("Answer.").result).output, {"card": {"text": "final"}})

    async def test_denied_answer_goes_back_to_the_model(self) -> None:
        """given an afterTool hook that denies the first answer, when the model answers again, then
        the denied value goes back to the model and only the later answer ends the run
        """
        checked = 0

        def fact_check(ctx: StepContext, call: ToolCall, result: ToolResult) -> Decision:
            nonlocal checked
            if call.name != "answer":
                return Proceed()
            checked += 1
            return Deny(reason="cite a source") if checked == 1 else Proceed()

        model = ScriptedModel(
            [
                calls(("c1", "answer", '{"text":"Trust me."}')),
                calls(("c2", "answer", '{"text":"Per the docs: a small SDK."}')),
            ]
        )
        agent = define_agent(
            name="reader",
            model=model,
            tools=[answer],
            middleware=[Middleware(after_tool=fact_check)],
            end_on="answer",
            budget=Budget(max_steps=3),
        )

        result = await agent.run("What is lugos?").result

        self.assertEqual(len(model.requests), 2)
        self.assertEqual(
            model.requests[1].messages[-1],
            ToolMessage(
                content=(
                    ToolResult(
                        call_id="c1",
                        name="answer",
                        kind="denied",
                        output={"code": "denied", "message": "cite a source"},
                    ),
                )
            ),
        )
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(result.output, {"card": {"text": "Per the docs: a small SDK."}})

    async def test_reply_without_tool_call(self) -> None:
        """given a reply with text and no tool call, when it arrives in tool-only mode, then the run
        ends with run.error tool_call_missing
        """
        model = ScriptedModel(
            [
                [
                    TextDeltaPart(delta="lugos is a small SDK."),
                    FinishPart(
                        finish_reason=FinishReason(unified="stop"),
                        usage=ReportedUsage(input_tokens=10, output_tokens=5),
                    ),
                ]
            ]
        )
        agent = define_agent(
            name="reader",
            model=model,
            tools=[answer],
            end_on="answer",
            budget=Budget(max_steps=2),
        )

        events = await events_of(agent.run("What is lugos?"))

        self.assertFalse(any(isinstance(event, TextDelta) for event in events))
        last = events[-1]
        assert isinstance(last, RunFailed)
        self.assertEqual(last.error.code, "tool_call_missing")

    async def test_tool_choice_rules(self) -> None:
        """given a tool choice, when the agent is defined, then a named choice may only be the end
        tool, required needs endOn, and endOn must name one of the tools
        """
        model = ScriptedModel([])

        def define(
            end_on: str | None = None,
            tool_choice: ToolChoice | None = None,
            stream_text: Literal["live", "held"] | None = None,
            output: OutputSchema | None = None,
        ) -> Agent:
            return define_agent(
                name="reader",
                model=model,
                tools=[search, answer],
                budget=Budget(max_steps=2),
                end_on=end_on,
                tool_choice=tool_choice,
                stream_text=stream_text,
                output=output,
            )

        named: ToolChoice = NamedTool(name="answer")

        define(end_on="answer", tool_choice=named)
        define(end_on="answer", tool_choice="auto")
        with self.assertRaises(LugosConfigError):
            define(end_on="answer", tool_choice=NamedTool(name="search"))
        with self.assertRaises(LugosConfigError):
            define(tool_choice=named)
        with self.assertRaises(LugosConfigError):
            define(tool_choice="required")
        with self.assertRaises(LugosConfigError):
            define(end_on="answer", tool_choice="none")
        with self.assertRaises(LugosConfigError) as unknown:
            define(end_on="reply")
        self.assertIn("endOn names an unknown tool: reply", str(unknown.exception))
        with self.assertRaises(LugosConfigError):
            define(end_on="answer", stream_text="live")
        # The end tool's value is the output: an output schema as well would be a second answer.
        output = OutputSchema(schema={"type": "object"}, validate=lambda value: Valid(value=value))
        with self.assertRaises(LugosConfigError):
            define(end_on="answer", output=output)
        self.assertEqual(len(model.requests), 0)
