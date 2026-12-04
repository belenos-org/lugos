# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/ask-approval-before-a-tool-call.test.ts
"""Ask approval before a tool call.

Task: make a tool call wait for a human's approval. This file shows the predicate form, which asks
only when the input calls for it, and stops at the pause: approving and resuming the run are shown
in the core's usage tests (approve a tool call and resume).
"""

from collections.abc import Callable

from lugos.core import Budget, JsonValue, RunResult, ToolContext, define_agent
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import define_tool

from ..support.agents import ANY_OBJECT, call_turn, text_turn


def copies_of(input: JsonValue) -> int:
    """Return the number of copies a call renews."""
    copies = input.get("copies") if isinstance(input, dict) else None
    return copies if isinstance(copies, int) else 0


class AskApprovalBeforeAToolCallTest(OfflineAsyncTestCase):
    """Ask approval before a tool call."""

    async def test_predicate(self) -> None:
        """given a write tool whose needsApproval is true or a predicate, when the model calls it,
        then the run pauses with an approval request only when the predicate says so
        """
        renewed: list[int] = []

        def renew(input: JsonValue, _ctx: ToolContext) -> object:
            renewed.append(copies_of(input))
            return "renewed"

        def above_three(input: JsonValue, _ctx: ToolContext) -> bool:
            return copies_of(input) > 3

        async def run(
            needs_approval: bool | Callable[[JsonValue, ToolContext], bool], copies: int
        ) -> RunResult:
            tool = define_tool(
                name="renew_loans",
                description="Renew the member’s loans.",  # noqa: RUF001 (the reference's apostrophe)
                input=ANY_OBJECT,
                effect="write",
                needs_approval=needs_approval,
                execute=renew,
            )
            agent = define_agent(
                name="desk",
                model=fake_model(
                    [
                        call_turn([("call-1", "renew_loans", f'{{"copies":{copies}}}')]),
                        text_turn("Renewed."),
                    ]
                ),
                tools=[tool],
                budget=Budget(max_steps=3),
            )
            return await agent.run("Renew my loans.").result

        always = await run(True, 1)
        self.assertEqual(always.stop_reason, "interrupted")
        assert always.state is not None
        self.assertEqual(
            [
                (request.call.name if request.call else None, request.effect)
                for request in always.state.approvals
            ],
            [("renew_loans", "write")],
        )

        few = await run(above_three, 2)
        self.assertEqual((few.stop_reason, few.output), ("end", "Renewed."))

        many = await run(above_three, 5)
        self.assertEqual(many.stop_reason, "interrupted")
        self.assertEqual(renewed, [2])  # only the tool call that needed no approval ran
