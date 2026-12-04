# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/tool-not-offered.test.ts
"""A tool hidden at a step is refused (M13, ADR 0016, section 5).

The refusal is `tool_not_offered`, and the offered names are not saved, so a recovery from a
`reply` save point accepts every tool.
"""

from collections.abc import Sequence
from dataclasses import replace

from lugos.core import (
    Agent,
    AgentEvent,
    Budget,
    Decision,
    Deny,
    JsonValue,
    Middleware,
    ModelStreamPart,
    PrepareContext,
    PreparedRequest,
    Proceed,
    RunFinished,
    SaveState,
    SerializedRunState,
    StepContext,
    Tool,
    ToolCall,
    ToolContext,
    ToolResult,
    ToolResultReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.save_port import SavePortDouble
from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool_turn,
)

Turns = Sequence[Sequence[ModelStreamPart]]


def results_of(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the tool results the events carry."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


class ToolNotOfferedTest(OfflineAsyncTestCase):
    """tool_not_offered."""

    async def test_tool_not_offered(self) -> None:
        """FR-CTX8: given tools a and b, a hook that offers only a, and a model that calls b, then b
        again at the next step, then answers; the same with a durable run killed after its first
        reply save point and recovered; the same with no hook and a call to an absent tool c, when
        each runs, then both calls to b get tool_not_offered, b's execute never runs and the run
        goes on to end; after the recovery the first step's call to b is accepted and the next
        step's call is refused; a beforeTool hook that denies b keeps it from running, recovery
        included; without a hook, c still gets unknown_tool
        """
        executed: list[str] = []

        def tool(name: str) -> Tool[object]:
            def execute(_input: object, _ctx: ToolContext) -> JsonValue:
                executed.append(name)
                return f"{name} done"

            return Tool(
                name=name,
                description=f"The {name} tool.",
                input_schema={"type": "object"},
                effect="read",
                execute=execute,
            )

        def offer_a(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
            return replace(request, tools=tuple(s for s in request.tools if s.name == "a"))

        def deny_b_hook(_ctx: StepContext, call: ToolCall) -> Decision:
            return Deny(reason="b is not for you") if call.name == "b" else Proceed()

        only_a = Middleware(prepare_model=offer_a)
        deny_b = Middleware(before_tool=deny_b_hook)

        def build(turns: Turns, middleware: Sequence[Middleware]) -> Agent:
            return define_agent(
                name="selective",
                model=ScriptedModel(turns),
                tools=[tool("a"), tool("b")],
                middleware=middleware,
                budget=Budget(max_steps=4),
                clock=FixedClock(),
                ids=SequentialIds(),
            )

        def call_b(id: str) -> list[ModelStreamPart]:
            return tool_turn([(id, "b", "{}")])

        def not_offered(call_id: str) -> ToolResult:
            return ToolResult(
                call_id=call_id,
                name="b",
                kind="error",
                output={"code": "tool_not_offered", "message": "Tool not offered at this step: b"},
            )

        # A plain run: both calls are refused, and the run goes on.
        executed.clear()
        plain = build([call_b("c1"), call_b("c2"), text_turn(["Done."])], [only_a]).run("Go.")
        plain_events = await collect(plain)
        self.assertEqual(results_of(plain_events), [not_offered("c1"), not_offered("c2")])
        self.assertEqual(executed, [])
        self.assertEqual((await plain.result).stop_reason, "end")

        # A durable run recovered from its first reply save point.
        async def reply_state(middleware: Sequence[Middleware]) -> SerializedRunState:
            port = SavePortDouble()
            turns = [call_b("c1"), call_b("c2"), text_turn(["Done."])]
            await port.collect(build(turns, middleware).run("Go.", durable=port))
            reply = next((r.save for r in port.saves if r.save.point == "reply"), None)
            assert isinstance(reply, SaveState), "no reply checkpoint"
            return reply.state

        async def recover(middleware: Sequence[Middleware]) -> tuple[list[AgentEvent], list[str]]:
            executed.clear()
            state = await reply_state(middleware)
            executed.clear()
            port = SavePortDouble()
            agent = build([call_b("c2"), text_turn(["Done."])], middleware)
            events = await port.collect(agent.run(resume=state, durable=port))
            return events, list(executed)

        recovered_events, recovered_executed = await recover([only_a])
        self.assertEqual(
            results_of(recovered_events),
            [ToolResult(call_id="c1", name="b", kind="value", output="b done"), not_offered("c2")],
        )
        self.assertEqual(recovered_executed, ["b"])
        self.assertEqual(recovered_events[-1], RunFinished(stop_reason="end", output="Done."))

        # With a beforeTool hook that denies b, b never runs, recovery included.
        guarded_events, guarded_executed = await recover([only_a, deny_b])
        self.assertEqual(guarded_executed, [])
        first, second = results_of(guarded_events)[:2]
        self.assertEqual(
            first,
            ToolResult(
                call_id="c1",
                name="b",
                kind="denied",
                output={"code": "denied", "message": "b is not for you"},
            ),
        )
        self.assertEqual(second, not_offered("c2"))

        # Without a hook, an absent tool is still unknown.
        executed.clear()
        absent = build([tool_turn([("c3", "c", "{}")]), text_turn(["Done."])], []).run("Go.")
        absent_events = await collect(absent)
        self.assertEqual(
            results_of(absent_events),
            [
                ToolResult(
                    call_id="c3",
                    name="c",
                    kind="error",
                    output={"code": "unknown_tool", "message": "Unknown tool: c"},
                )
            ],
        )
