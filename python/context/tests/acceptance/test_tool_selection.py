# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/context/test/acceptance/tool-selection.test.ts
"""FR-CTX15 (plan.md, M13; ADR 0016, section 8).

tool_selection offers the tools `select` names, the `always` names and the end tool, in the
agent's order; a hidden tool the model calls is refused.
"""

from collections.abc import Sequence

from lugos.context import tool_selection
from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ModelStreamPart,
    PrepareContext,
    RunStarted,
    Tool,
    ToolCall,
    ToolContext,
    ToolResult,
    ToolResultReported,
    ToolSpec,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model


def call(call_id: str, name: str, input: str) -> list[ModelStreamPart]:
    """Return a turn that calls `name` with `input`."""
    return [
        ToolCall(call_id=call_id, name=name, input=input),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


class ToolSelectionTest(OfflineAsyncTestCase):
    """toolSelection."""

    async def test_selection(self) -> None:
        """FR-CTX15: given toolSelection with a select returning ['c', 'x'] for tools a, b, c, d,
        always: ['a'] and endOn: 'b', and a model that calls d, then answers through b, when a
        run is made, then the request's tools are a, b, c in the agent's order, the call to d is
        refused with tool_not_offered and d never runs, and select receives the hook context and
        the planned tools
        """
        executed: list[str] = []

        def tool(name: str) -> Tool[object]:
            def execute(input: object, _ctx: ToolContext) -> object:
                executed.append(name)
                return input

            return Tool[object](
                name=name,
                description=f"The {name} tool.",
                input_schema={"type": "object"},
                effect="read",
                execute=execute,
            )

        seen: list[tuple[str, int, bool, list[str]]] = []

        def select(ctx: PrepareContext, tools: Sequence[ToolSpec]) -> list[str]:
            seen.append((ctx.run_id, ctx.step, ctx.signal.aborted, [s.name for s in tools]))
            return ["c", "x"]

        model = fake_model([call("c1", "d", "{}"), call("c2", "b", '"the answer"')])
        agent = define_agent(
            name="selective",
            model=model,
            tools=[tool("a"), tool("b"), tool("c"), tool("d")],
            end_on="b",
            middleware=[tool_selection(select=select, always=["a"], end_on="b")],
            budget=Budget(max_steps=3),
        )

        run = agent.run("Go.")
        results: list[ToolResult] = []
        started: list[str] = []
        async for event in run:
            if isinstance(event, RunStarted):
                started.append(event.run_id)
            if isinstance(event, ToolResultReported):
                results.append(event.result)
        result = await run.result

        self.assertEqual(
            [[spec.name for spec in request.tools] for request in model.requests],
            [["a", "b", "c"], ["a", "b", "c"]],
        )
        self.assertEqual(
            results[0],
            ToolResult(
                call_id="c1",
                name="d",
                kind="error",
                output={"code": "tool_not_offered", "message": "Tool not offered at this step: d"},
            ),
        )
        self.assertEqual(executed, ["b"])
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(result.output, "the answer")
        all_tools = ["a", "b", "c", "d"]
        self.assertEqual(
            seen, [(started[0], 1, False, all_tools), (started[0], 2, False, all_tools)]
        )
