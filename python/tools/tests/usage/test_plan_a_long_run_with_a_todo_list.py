# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/plan-a-long-run-with-a-todo-list.test.ts
"""Plan a long run with a todo list.

Task: let a model that does not plan on its own keep a todo list during a long run. The tool is
opt-in and costs tokens at each update: add it only where it helps. Give the agent both the tool
and its middleware: the middleware denies a reply that calls the tool twice.
"""

import json

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    TextDeltaPart,
    ToolCall,
    ToolResult,
    ToolResultReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import todo_tool


class PlanALongRunWithATodoListTest(OfflineAsyncTestCase):
    """Plan a long run with a todo list."""

    async def test_plan(self) -> None:
        """given todoTool in an agent with its middleware, when the model writes its list, then
        calls the tool twice in one reply, then the tool result is the list sent and both parallel
        calls are denied
        """
        plan: JsonValue = [
            {"content": "Find the book", "status": "completed"},
            {"content": "Reserve it", "status": "in_progress"},
        ]
        tool, middleware = todo_tool()
        model = fake_model(
            [
                [
                    ToolCall(call_id="c1", name=tool.name, input=json.dumps({"todos": plan})),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    # The order of two lists sent in one reply would be ambiguous: both are denied.
                    ToolCall(call_id="c2", name=tool.name, input='{"todos":[]}'),
                    ToolCall(call_id="c3", name=tool.name, input='{"todos":[]}'),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="Reserved."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        )
        librarian = define_agent(
            name="librarian",
            model=model,
            tools=[tool],
            middleware=[middleware],
            budget=Budget(max_steps=4),
        )

        run = librarian.run("Reserve the book I asked about.")
        results: list[ToolResult] = []
        async for event in run:
            if isinstance(event, ToolResultReported):
                results.append(event.result)

        # The list lives only in the transcript: the default name is write_todos.
        self.assertEqual(
            [(each.call_id, each.kind) for each in results],
            [("c1", "value"), ("c2", "denied"), ("c3", "denied")],
        )
        self.assertEqual(results[0].output, plan)
        self.assertEqual(tool.name, "write_todos")
        self.assertEqual((await run.result).output, "Reserved.")
