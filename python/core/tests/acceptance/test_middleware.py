# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/middleware.test.ts
"""Middleware decisions."""

from collections.abc import Sequence
from dataclasses import dataclass

from lugos.core import (
    Agent,
    AssistantMessage,
    Budget,
    Decision,
    DecisionMade,
    Deny,
    Guide,
    JsonValue,
    Middleware,
    ModelPort,
    Proceed,
    RunFinished,
    StepContext,
    StepStarted,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    Usage,
    UserMessage,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool_turn,
)


@dataclass
class Built:
    """An agent with `send` and `look` tools, and the names of the tools it ran."""

    executed: list[str]
    agent: Agent


def build(model: ModelPort, middleware: Sequence[Middleware], max_steps: int = 3) -> Built:
    """Return an agent with two write tools that log their names."""
    executed: list[str] = []

    def tool(name: str) -> Tool[object]:
        def execute(_input: object, _ctx: ToolContext) -> JsonValue:
            executed.append(name)
            return "done"

        return Tool(
            name=name,
            description=f"The {name} tool.",
            input_schema={"type": "object"},
            effect="write",
            execute=execute,
        )

    agent = define_agent(
        name="a",
        model=model,
        tools=[tool("send"), tool("look")],
        middleware=middleware,
        budget=Budget(max_steps=max_steps),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    return Built(executed, agent)


class MiddlewareTest(OfflineAsyncTestCase):
    """Middleware decisions."""

    async def test_before_model_deny(self) -> None:
        """FR-M1: given beforeModel returns deny, when a step starts, then a decision event is
        emitted, the run ends with denied, and the model is not called
        """
        model = ScriptedModel([text_turn(["never"])])
        deny = Middleware(before_model=lambda _ctx: Deny(reason="closed"))
        events = await collect(build(model, [deny]).agent.run("Go"))
        self.assertEqual(
            [event for event in events if isinstance(event, DecisionMade)],
            [DecisionMade(hook="beforeModel", decision=Deny(reason="closed"))],
        )
        self.assertEqual(events[-1], RunFinished(stop_reason="denied"))
        self.assertEqual(len(model.requests), 0)

    async def test_before_tool_deny_or_guide(self) -> None:
        """FR-M2: given beforeTool returns deny or guide, when a tool call arrives, then the tool
        does not run; a denied result or the feedback goes back to the model; the run continues
        """
        model = ScriptedModel(
            [tool_turn([("c1", "send", "{}"), ("c2", "look", "{}")]), text_turn(["ok"])]
        )

        async def gate(_ctx: StepContext, call: ToolCall) -> Decision:
            if call.name == "send":
                return Deny(reason="sending is off")
            return Guide(feedback="read the cache instead")

        guarded = build(model, [Middleware(before_tool=gate)])
        run = guarded.agent.run("Go")
        events = await collect(run)
        self.assertEqual(guarded.executed, [])
        self.assertEqual(
            model.requests[1].messages[-1],
            ToolMessage(
                content=(
                    ToolResult(
                        call_id="c1",
                        name="send",
                        kind="denied",
                        output={"code": "denied", "message": "sending is off"},
                    ),
                    ToolResult(
                        call_id="c2", name="look", kind="value", output="read the cache instead"
                    ),
                )
            ),
        )
        self.assertEqual(
            [event.hook for event in events if isinstance(event, DecisionMade)],
            ["beforeTool", "beforeTool"],
        )
        result = await run.result
        self.assertEqual((result.stop_reason, result.output), ("end", "ok"))

    async def test_after_model_guide(self) -> None:
        """FR-M3: given afterModel returns guide, when a reply arrives, then the reply is discarded
        but charged, the feedback is added, and a new step starts (it counts towards maxSteps)
        """

        def script() -> ScriptedModel:
            return ScriptedModel([text_turn(["long answer"], 10, 5), text_turn(["short"], 20, 2)])

        replies = 0

        def after_model(_ctx: StepContext, _reply: AssistantMessage) -> Decision:
            nonlocal replies
            replies += 1
            return Guide(feedback="Be brief.") if replies == 1 else Proceed()

        brief = Middleware(after_model=after_model)
        model = script()
        run = build(model, [brief]).agent.run("Go")
        events = await collect(run)
        self.assertEqual(
            model.requests[1].messages,
            (
                UserMessage(content=(TextPart(text="Go"),)),
                UserMessage(content=(TextPart(text="Be brief."),)),
            ),
        )
        self.assertEqual(len([event for event in events if isinstance(event, StepStarted)]), 2)
        result = await run.result
        self.assertEqual(
            (result.stop_reason, result.output, result.usage),
            ("end", "short", Usage(input_tokens=30, output_tokens=7)),
        )

        replies = 0
        limited = await build(script(), [brief], 1).agent.run("Go").result
        self.assertEqual(
            (limited.stop_reason, limited.usage),
            ("max_steps", Usage(input_tokens=10, output_tokens=5)),
        )

    async def test_first_deny_short_circuits(self) -> None:
        """FR-M4: given two middleware and the first returns deny, when a hook runs, then the second
        is not called
        """
        consulted: list[str] = []
        first = Middleware(before_model=lambda _ctx: Deny(reason="no"))

        def second_hook(_ctx: StepContext) -> Decision:
            consulted.append("second")
            return Proceed()

        second = Middleware(before_model=second_hook)
        result = (
            await build(ScriptedModel([text_turn(["x"])]), [first, second]).agent.run("Go").result
        )
        self.assertEqual(result.stop_reason, "denied")
        self.assertEqual(consulted, [])
