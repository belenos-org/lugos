# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/acceptance/todo-tool.test.ts
"""FR-CTX19 (plan.md, M13; ADR 0016, section 10): todo_tool replaces the whole list at each call,
keeps it only in tool results, and its middleware denies parallel calls.
"""

import json

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    SystemMessage,
    TextDeltaPart,
    ToolCall,
    ToolResult,
    ToolResultReported,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import todo_tool


def calls(*each: tuple[str, JsonValue]) -> list[ModelStreamPart]:
    """Return a reply that calls write_todos once per (call id, input)."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=call_id, name="write_todos", input=json.dumps(input))
        for call_id, input in each
    ]
    parts.append(FinishPart(finish_reason=FinishReason(unified="tool-calls")))
    return parts


class TodoToolTest(OfflineAsyncTestCase):
    """todo_tool."""

    async def test_lists_and_parallel_calls(self) -> None:
        """FR-CTX19: given todoTool() in an agent with its middleware, when the model calls it with
        a list of three items, then two, then twice in one reply, then with a status done, then
        the first two results are exactly the lists sent, both parallel calls are denied and
        neither runs, the invalid status gives input_invalid, the tool's effect is read and it is
        idempotent, and no system message changes during the run
        """
        three: JsonValue = [
            {"content": "Read the brief", "status": "completed"},
            {"content": "Draft the plan", "status": "in_progress"},
            {"content": "Send it", "status": "pending"},
        ]
        two: JsonValue = [
            {"content": "Draft the plan", "status": "completed"},
            {"content": "Send it", "status": "in_progress"},
        ]
        model = fake_model(
            [
                calls(("c1", {"todos": three})),
                calls(("c2", {"todos": two})),
                calls(("c3", {"todos": []}), ("c4", {"todos": two})),
                calls(("c5", {"todos": [{"content": "Send it", "status": "done"}]})),
                [
                    TextDeltaPart(delta="Sent."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        )
        tool, middleware = todo_tool()
        agent = define_agent(
            name="planner",
            instructions="Plan, then act.",
            model=model,
            tools=[tool],
            middleware=[middleware],
            budget=Budget(max_steps=6),
        )

        run = agent.run("Send the plan.")
        results: list[ToolResult] = []
        async for event in run:
            if isinstance(event, ToolResultReported):
                results.append(event.result)
        result = await run.result

        self.assertEqual(tool.name, "write_todos")
        self.assertEqual(tool.effect, "read")
        self.assertIs(tool.idempotent, True)
        self.assertEqual(
            results[:2],
            [
                ToolResult(call_id="c1", name="write_todos", kind="value", output=three),
                ToolResult(call_id="c2", name="write_todos", kind="value", output=two),
            ],
        )
        self.assertEqual(
            [(each.call_id, each.kind) for each in results[2:4]],
            [("c3", "denied"), ("c4", "denied")],
        )
        self.assertEqual((results[4].call_id, results[4].kind), ("c5", "error"))
        output = results[4].output
        self.assertEqual(output.get("code") if isinstance(output, dict) else None, "input_invalid")
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(result.output, "Sent.")
        for request in model.requests:
            self.assertEqual(
                [each for each in request.messages if isinstance(each, SystemMessage)],
                [SystemMessage(content="Plan, then act.")],
            )
