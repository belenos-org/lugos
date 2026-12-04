# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/handle-a-run-that-stops-early.test.ts
"""Handle a run that stops early.

Task: tell why a run stopped and react to it: a stop reason, an error tool result the model
sees, a run.error, or a configuration mistake that raises before any run.
Guide: docs/guides/core.md, "Failure cases".
"""

import math
from collections.abc import AsyncIterable, AsyncIterator, Callable, Sequence
from dataclasses import dataclass, replace

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Budget,
    ErrorPart,
    FinishPart,
    FinishReason,
    Invalid,
    Issue,
    JsonValue,
    LugosConfigError,
    LugosError,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    RunFailed,
    RunFinished,
    RunResult,
    RunStarted,
    SerializableError,
    TextDelta,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolErrorCode,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    Usage,
    UsageReported,
    Valid,
    define_agent,
    event_to_json,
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


def call_tool(call_id: str, input: str, name: str = "echo") -> list[ModelStreamPart]:
    """Return a reply that calls the tool `name`."""
    return [
        ToolCall(call_id=call_id, name=name, input=input),
        FinishPart(
            finish_reason=FinishReason(unified="tool-calls"),
            usage=ReportedUsage(input_tokens=10, output_tokens=5),
        ),
    ]


ANSWER: list[ModelStreamPart] = [
    TextDeltaPart(delta="Done."),
    FinishPart(
        finish_reason=FinishReason(unified="stop"),
        usage=ReportedUsage(input_tokens=10, output_tokens=2),
    ),
]


@dataclass(frozen=True)
class Text:
    """The validated input of the echo tool."""

    text: str


def text_input(value: JsonValue) -> Valid[Text] | Invalid:
    """Accept `{"text": <string>}`, as a schema library's validator would."""
    if isinstance(value, dict):
        text = value.get("text")
        if isinstance(text, str):
            return Valid(value=Text(text=text))
    return Invalid(issues=(Issue(message="text must be a string"),))


echo = Tool[Text](
    name="echo",
    description="Echo a text.",
    input_schema={
        "type": "object",
        "properties": {"text": {"type": "string"}},
        "required": ["text"],
    },
    validate=text_input,
    effect="read",
    execute=lambda input, ctx: input.text,
)


async def events_of(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


def terminal(event: AgentEvent) -> bool:
    """Tell whether an event ends a run."""
    return isinstance(event, (RunFinished, RunFailed))


def budget(**limits: float) -> Budget:
    """Return a budget of 2 steps whose limits may be any number, as an application computes it."""
    return replace(Budget(max_steps=2), **limits)


class HandleARunThatStopsEarlyTest(OfflineAsyncTestCase):
    """Handle a run that stops early."""

    async def test_max_steps(self) -> None:
        """given a model that keeps asking for tools and maxSteps: 2, when it runs, then the model
        is called exactly twice and the run ends with max_steps
        """
        model = ScriptedModel(
            [
                call_tool("c1", '{"text":"a"}'),
                call_tool("c2", '{"text":"b"}'),
                call_tool("c3", '{"text":"c"}'),
            ]
        )
        looping = define_agent(
            name="looping", model=model, tools=[echo], budget=Budget(max_steps=2)
        )

        run = looping.run("Go.")
        events = await events_of(run)

        self.assertEqual(len(model.requests), 2)
        self.assertEqual(len([e for e in events if isinstance(e, ToolResultReported)]), 2)
        self.assertEqual(events[-1], RunFinished(stop_reason="max_steps"))
        self.assertEqual((await run.result).stop_reason, "max_steps")

    async def test_input_tokens_left(self) -> None:
        """given a request that cannot fit the input tokens left, when the run starts, then the
        model is never called and the run ends with budget, charged nothing
        """
        model = ScriptedModel([ANSWER])
        tight = define_agent(
            name="tight", model=model, budget=Budget(max_steps=4, max_input_tokens=10)
        )

        result = await tight.run("A question longer than ten tokens.").result

        self.assertEqual(len(model.requests), 0)
        self.assertEqual(
            result,
            RunResult(stop_reason="budget", usage=Usage(input_tokens=0, output_tokens=0)),
        )

    async def test_aborted_before_start(self) -> None:
        """given a signal aborted before the run starts, when it runs, then it emits run.started
        then run.finished aborted, with no step and no model call
        """
        model = ScriptedModel([ANSWER])
        agent = define_agent(name="gone", model=model, budget=Budget(max_steps=4))
        leave = AbortController()
        leave.abort()

        events = await events_of(agent.run("Hi", signal=leave.signal))

        self.assertEqual(
            [event_to_json(event)["type"] for event in events], ["run.started", "run.finished"]
        )
        self.assertIsInstance(events[0], RunStarted)
        self.assertEqual(events[-1], RunFinished(stop_reason="aborted"))
        self.assertEqual(len(model.requests), 0)

    async def test_mistakes_go_back_to_the_model(self) -> None:
        """given model mistakes (an unknown tool, input that is not JSON, input the validator
        refuses) and a tool that throws, when they run, then each goes back to the model as an error
        tool result and the run goes on
        """

        def fail(input: JsonValue, ctx: ToolContext) -> JsonValue:
            raise TypeError("the warehouse is closed")

        broken = Tool[JsonValue](
            name="broken",
            description="Always fails.",
            input_schema={"type": "object"},
            effect="read",
            execute=fail,
        )
        model = ScriptedModel(
            [
                [
                    ToolCall(call_id="c1", name="delete_everything", input="{}"),
                    ToolCall(call_id="c2", name="echo", input="{not json"),
                    ToolCall(call_id="c3", name="echo", input='{"text":42}'),
                    ToolCall(call_id="c4", name="broken", input="{}"),
                    ToolCall(call_id="c5", name="echo", input='{"text":"fine"}'),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                ANSWER,
            ]
        )
        sloppy = define_agent(
            name="sloppy", model=model, tools=[echo, broken], budget=Budget(max_steps=4)
        )

        run = sloppy.run("Go.")
        results = [
            event.result for event in await events_of(run) if isinstance(event, ToolResultReported)
        ]

        def error(call_id: str, name: str, code: ToolErrorCode, message: str) -> ToolResult:
            return ToolResult(
                call_id=call_id, name=name, kind="error", output={"code": code, "message": message}
            )

        expected = [
            error("c1", "delete_everything", "unknown_tool", "Unknown tool: delete_everything"),
            error("c2", "echo", "input_invalid", "Invalid input: not valid JSON"),
            error("c3", "echo", "input_invalid", "Invalid input: text must be a string"),
            error("c4", "broken", "tool_failed", "TypeError: the warehouse is closed"),
            ToolResult(call_id="c5", name="echo", kind="value", output="fine"),
        ]
        self.assertEqual(results, expected)
        self.assertEqual(model.requests[1].messages[-1], ToolMessage(content=tuple(expected)))
        self.assertEqual((await run.result).stop_reason, "end")

    async def test_reply_cut_short(self) -> None:
        """given a reply cut short by its output limit, when the stream ends, then the run ends with
        run.error model_incomplete, the reply is charged and its tool call does not run
        """
        executed = 0

        def count(input: JsonValue, ctx: ToolContext) -> JsonValue:
            nonlocal executed
            executed += 1
            return executed

        counted = Tool[JsonValue](
            name="echo",
            description="Count the executions.",
            input_schema={"type": "object"},
            effect="read",
            execute=count,
        )
        model = ScriptedModel(
            [
                [
                    TextDeltaPart(delta="Your order is"),
                    ToolCall(call_id="c1", name="echo", input='{"text":"x"}'),
                    FinishPart(
                        finish_reason=FinishReason(unified="length"),
                        usage=ReportedUsage(input_tokens=9, output_tokens=50),
                    ),
                ]
            ]
        )
        cut = define_agent(name="cut", model=model, tools=[counted], budget=Budget(max_steps=4))

        run = cut.run("Where is my order?")
        events = await events_of(run)
        result = await run.result

        self.assertEqual(
            events[-2:],
            [
                UsageReported(usage=Usage(input_tokens=9, output_tokens=50)),
                RunFailed(
                    error=SerializableError(
                        name="LugosError",
                        message="the model reply is incomplete (finish reason: length)",
                        code="model_incomplete",
                    )
                ),
            ],
        )
        self.assertEqual(executed, 0)
        self.assertIsNone(result.stop_reason)
        assert result.error is not None
        self.assertEqual(result.error.code, "model_incomplete")
        self.assertEqual(result.usage, Usage(input_tokens=9, output_tokens=50))

    async def test_stream_without_finish(self) -> None:
        """given a stream that ends without a finish part, when it ends, then the run ends with
        run.error model_incomplete and the reply is charged at its worst case
        """
        model = ScriptedModel([[TextDeltaPart(delta="Your order is")]])
        agent = define_agent(
            name="cut", model=model, budget=Budget(max_steps=4, max_output_tokens=30)
        )

        result = await agent.run("Where is my order?").result

        self.assertEqual(len(model.requests), 1)
        self.assertEqual(
            result.error,
            SerializableError(
                name="LugosError",
                message="the model reply is incomplete (no finish part)",
                code="model_incomplete",
            ),
        )
        self.assertEqual(result.usage.output_tokens, 30)
        self.assertTrue(result.usage.estimated)

    async def test_coded_model_error_is_a_value(self) -> None:
        """given a model call that fails with a coded error, when the run handles it, then result
        resolves with that error as a serializable value, it does not reject
        """

        class Down:
            id = "test:down"

            async def stream(
                self, request: ModelRequest, signal: AbortSignal
            ) -> AsyncIterator[ModelStreamPart]:
                # The model fails before its first part.
                raise LugosError("rate_limited", "too many requests, retry in 30 s")
                yield  # makes `stream` an async generator

        agent = define_agent(name="unlucky", model=Down(), budget=Budget(max_steps=4))

        run = agent.run("Hi")
        events = await events_of(run)
        error = (await run.result).error

        expected = SerializableError(
            name="LugosError", message="too many requests, retry in 30 s", code="rate_limited"
        )
        self.assertEqual(error, expected)
        self.assertEqual(events[-1], RunFailed(error=expected))
        # The request may have reached the provider, so the model call is charged at its worst case.
        charged = events[-2]
        assert isinstance(charged, UsageReported)
        self.assertTrue(charged.usage.estimated)

        # A stream that reports an error part ends the same way, and nothing after it is read.
        cut = ScriptedModel(
            [[ErrorPart(error=RuntimeError("connection reset")), TextDeltaPart(delta="late")]]
        )
        after = await events_of(
            define_agent(name="cut", model=cut, budget=Budget(max_steps=1)).run("Hi")
        )
        self.assertEqual(
            after[-1],
            RunFailed(error=SerializableError(name="RuntimeError", message="connection reset")),
        )
        self.assertFalse(any(isinstance(event, TextDelta) for event in after))

    async def test_exactly_one_terminal_event(self) -> None:
        """given any way a run ends, when it ends, then exactly one terminal event is emitted, and
        it is the last one
        """
        leave = AbortController()
        leave.abort()
        runs = [
            define_agent(name="end", model=ScriptedModel([ANSWER]), budget=Budget(max_steps=1)).run(
                "a"
            ),
            define_agent(
                name="steps",
                model=ScriptedModel([call_tool("c", '{"text":"a"}')]),
                tools=[echo],
                budget=Budget(max_steps=1),
            ).run("b"),
            define_agent(
                name="abort", model=ScriptedModel([ANSWER]), budget=Budget(max_steps=1)
            ).run("c", signal=leave.signal),
            define_agent(name="error", model=ScriptedModel([]), budget=Budget(max_steps=1)).run(
                "d"
            ),
        ]
        for run in runs:
            events = await events_of(run)
            self.assertEqual(len([event for event in events if terminal(event)]), 1)
            self.assertTrue(terminal(events[-1]))

    async def test_configuration_that_can_never_work(self) -> None:
        """given a configuration that can never work, when defineAgent is called, then it throws
        LugosConfigError with code config_invalid, before any run
        """
        model = ScriptedModel([])
        twin = Tool[JsonValue](
            name="echo",
            description="Another tool with the same name.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda input, ctx: None,
        )
        mistakes: list[Callable[[], object]] = [
            lambda: define_agent(name="a", model=model, budget=budget(max_steps=0)),
            lambda: define_agent(name="a", model=model, budget=budget(max_steps=1.5)),
            lambda: define_agent(name="a", model=model, budget=budget(max_input_tokens=-1)),
            lambda: define_agent(name="a", model=model, budget=budget(max_output_tokens=2.5)),
            lambda: define_agent(name="a", model=model, budget=budget(max_input_tokens=0.5)),
            lambda: define_agent(
                name="a", model=model, budget=Budget(max_steps=2), max_parallel_tools=0
            ),
            lambda: define_agent(
                name="a", model=model, budget=Budget(max_steps=2), tools=[echo, twin]
            ),
        ]
        # Limits computed by the application can be NaN or infinite: they are refused too.
        for limit in (math.nan, math.inf):
            mistakes += [
                lambda limit=limit: define_agent(
                    name="a", model=model, budget=budget(max_steps=limit)
                ),
                lambda limit=limit: define_agent(
                    name="a", model=model, budget=budget(max_input_tokens=limit)
                ),
                lambda limit=limit: define_agent(
                    name="a", model=model, budget=budget(max_output_tokens=limit)
                ),
            ]
        for mistake in mistakes:
            with self.assertRaises(LugosConfigError) as caught:
                mistake()
            self.assertIsInstance(caught.exception, LugosError)
            self.assertEqual(type(caught.exception).__name__, "LugosConfigError")
            self.assertEqual(caught.exception.code, "config_invalid")
        with self.assertRaises(LugosConfigError) as twice:
            mistakes[6]()
        self.assertIn("two tools are named echo", str(twice.exception))
        # Valid limits define an agent: zero token limits are allowed, as is max_parallel_tools 1.
        define_agent(
            name="b",
            model=model,
            tools=[echo],
            max_parallel_tools=1,
            budget=Budget(max_steps=1, max_input_tokens=0, max_output_tokens=0),
        )
