# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/delegate-a-task-to-a-subagent.test.ts
"""Delegate a task to a subagent.

Task: let an agent delegate a task to a subagent with its own instructions, tools and budget. The
subagent runs inside one tool call: its output is the tool's value, its usage is charged to the
parent's budget, and its approvals surface as one question of the parent's run. Pass `ids` to the
child: its run id and its tools' idempotency keys then derive from the parent call's.
"""

import json

from lugos.core import (
    Agent,
    AgentEvent,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    IdGen,
    JsonValue,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolResultReported,
    Usage,
    define_agent,
    event_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import agent_tool


class DelegateATaskToASubagentTest(OfflineAsyncTestCase):
    """Delegate a task to a subagent."""

    async def test_billing_subagent(self) -> None:
        """given an agentTool over a billing subagent whose refund needs approval, when the parent
        runs, is interrupted, then resumed with the refund approved, then the parent's ask holds
        one boolean field per child request, the refund runs, the child's output is the tool's
        value, and the child's usage is in the parent's
        """
        refunded: list[str] = []

        def refund_order(_input: JsonValue, _ctx: ToolContext) -> object:
            refunded.append("order 7")
            return "refunded"

        refund = Tool[JsonValue](
            name="refund",
            description="Refunds an order.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=True,
            execute=refund_order,
        )
        # The child's model is shared by its segments: it continues where it stopped.
        child_model = fake_model(
            [
                [
                    ToolCall(call_id="c1", name="refund", input="{}"),
                    FinishPart(
                        finish_reason=FinishReason(unified="tool-calls"),
                        usage=ReportedUsage(input_tokens=30, output_tokens=8),
                    ),
                ],
                [
                    TextDeltaPart(delta="Order 7 refunded."),
                    FinishPart(
                        finish_reason=FinishReason(unified="stop"),
                        usage=ReportedUsage(input_tokens=50, output_tokens=4),
                    ),
                ],
            ]
        )
        child_events: list[str] = []

        def billing(ids: IdGen) -> Agent:
            return define_agent(
                name="billing",
                instructions="Refund only what the task names.",
                model=child_model,
                tools=[refund],
                budget=Budget(max_steps=4, max_output_tokens=500),
                ids=ids,
            )

        def on_event(event: AgentEvent) -> None:
            # The child's events never enter the parent's stream.
            child_events.append(str(event_to_json(event)["type"]))

        support = define_agent(
            name="support",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="p1", name="billing", input='{"task":"Refund order 7."}'),
                        FinishPart(
                            finish_reason=FinishReason(unified="tool-calls"),
                            usage=ReportedUsage(input_tokens=20, output_tokens=5),
                        ),
                    ],
                    [
                        TextDeltaPart(delta="Your refund is done."),
                        FinishPart(
                            finish_reason=FinishReason(unified="stop"),
                            usage=ReportedUsage(input_tokens=70, output_tokens=6),
                        ),
                    ],
                ]
            ),
            tools=[
                agent_tool(
                    name="billing",
                    description="Handles a billing task: refunds and invoices.",
                    # Required: the caller knows what the child's tools do.
                    effect="write",
                    child=billing,
                    on_event=on_event,
                )
            ],
            budget=Budget(max_steps=4),
        )

        first = await support.run("Please refund order 7.").result
        self.assertEqual(first.stop_reason, "interrupted")
        assert first.state is not None
        ask = first.state.approvals[0]
        assert ask.elicitation is not None
        # One boolean field per child request, described by its reason, tool and effect.
        properties = ask.elicitation.requested_schema.get("properties")
        assert isinstance(properties, dict)
        self.assertEqual(
            list(properties.values()),
            [
                {
                    "type": "boolean",
                    "title": "Approve",
                    "description": "refund needs approval (tool refund, effect write)",
                }
            ],
        )
        self.assertEqual(refunded, [])

        # The application stores the state (the carry is server state) and resumes with the answer.
        saved = run_state_from_json(json.loads(json.dumps(run_state_to_json(first.state))))
        field = next(iter(properties))
        resumed = support.run(
            resume=saved, approvals={ask.request_id: Approved(content={field: True})}
        )
        results: list[JsonValue] = []
        async for event in resumed:
            if isinstance(event, ToolResultReported):
                results.append(event.result.output)
        done = await resumed.result

        self.assertEqual(refunded, ["order 7"])
        self.assertEqual(results, ["Order 7 refunded."])
        self.assertEqual(done.output, "Your refund is done.")
        # The parent's usage counts the child's two model calls with its own.
        self.assertEqual(done.usage, Usage(input_tokens=50 + 70, output_tokens=4 + 6))
        self.assertEqual(first.usage, Usage(input_tokens=20 + 30, output_tokens=5 + 8))
        self.assertIn("interrupt", child_events)
