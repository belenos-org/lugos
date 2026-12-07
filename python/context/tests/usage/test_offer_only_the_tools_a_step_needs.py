# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/context/test/usage/offer-only-the-tools-a-step-needs.test.ts
"""Task: offer the model only the tools a step needs, with your own selection rule.

A hidden tool the model calls anyway is refused. Guide: docs/guides/context.md, "The steps" and
"Failure cases".
"""

from collections.abc import Sequence

from lugos.context import tool_selection
from lugos.core import (
    Budget,
    Effect,
    FinishPart,
    FinishReason,
    PrepareContext,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolResult,
    ToolResultReported,
    ToolSpec,
    define_agent,
    message_to_json,
)
from lugos.testing import OfflineAsyncTestCase, fake_model


def tool(name: str, effect: Effect) -> Tool[object]:
    """Return a tool that answers `<name> done`."""

    def execute(_input: object, _ctx: ToolContext) -> object:
        return f"{name} done"

    return Tool[object](
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect=effect,
        execute=execute,
    )


class OfferOnlyTheToolsAStepNeedsTest(OfflineAsyncTestCase):
    """Offer only the tools a step needs."""

    async def test_selection(self) -> None:
        """given toolSelection whose select offers the search tools while the user asks a
        question, when the model calls a hidden tool anyway, then the request lists only the
        selected tools, the hidden call gets tool_not_offered and never runs, and the run goes on
        """

        # Your rule: a keyword here; an embedding search in production.
        def select(ctx: PrepareContext, _tools: Sequence[ToolSpec]) -> list[str]:
            last = str(message_to_json(ctx.messages[-1]))
            return ["search_docs"] if "?" in last else ["search_docs", "open_ticket"]

        model = fake_model(
            [
                [
                    ToolCall(call_id="c1", name="open_ticket", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ],
                [
                    TextDeltaPart(delta="See the setup page."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ],
            ]
        )
        agent = define_agent(
            name="helpdesk",
            model=model,
            tools=[tool("search_docs", "read"), tool("open_ticket", "write"), tool("help", "read")],
            middleware=[tool_selection(select=select, always=["help"])],
            budget=Budget(max_steps=2),
        )

        run = agent.run("How do I set it up?")
        events = [event async for event in run]

        self.assertEqual([spec.name for spec in model.requests[0].tools], ["search_docs", "help"])
        results = [event.result for event in events if isinstance(event, ToolResultReported)]
        self.assertEqual(
            results,
            [
                ToolResult(
                    call_id="c1",
                    name="open_ticket",
                    kind="error",
                    output={
                        "code": "tool_not_offered",
                        "message": "Tool not offered at this step: open_ticket",
                    },
                )
            ],
        )
        self.assertEqual((await run.result).output, "See the setup page.")
