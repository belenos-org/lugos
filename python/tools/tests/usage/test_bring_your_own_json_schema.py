# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/bring-your-own-json-schema.test.ts
"""Bring your own JSON Schema.

Task: define a tool from a JSON Schema you already have, with any validator, for instance a
wrapper of your validation library. `ToolInputSchema` takes both as they are.
"""

from typing import TypedDict

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    Invalid,
    Issue,
    JsonValue,
    ToolContext,
    ToolResult,
    ToolResultReported,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import ToolInputSchema, define_tool

from ..support.agents import call_turn, code_of


class Loan(TypedDict):
    """The validated input of `lend_book`."""

    isbn: str


def is_loan(value: JsonValue) -> Valid[Loan] | Invalid:
    """Check a loan, by hand: no validation library is needed."""
    if isinstance(value, dict) and isinstance(isbn := value.get("isbn"), str):
        loan: Loan = {"isbn": isbn}
        return Valid(value=loan)
    return Invalid(issues=(Issue(message="isbn must be a string"),))


# The JSON Schema the model sees, given as is, next to the validator that checks the input.
LOAN_INPUT = ToolInputSchema(
    schema={"type": "object", "properties": {"isbn": {"type": "string"}}, "required": ["isbn"]},
    validate=is_loan,
)


class BringYourOwnJsonSchemaTest(OfflineAsyncTestCase):
    """Bring your own JSON Schema."""

    async def test_schema_and_validator(self) -> None:
        """given a tool defined from { schema, validate }, when the model calls it with valid then
        invalid input, then the model sees the schema unchanged, execute receives the validated
        input, and the invalid tool call is input_invalid
        """
        lent: list[str] = []

        def lend(loan: Loan, _ctx: ToolContext) -> object:
            lent.append(loan["isbn"])
            return "lent"

        tool = define_tool(
            name="lend_book",
            description="Lend a book.",
            input=LOAN_INPUT,
            effect="write",
            execute=lend,
        )
        model = fake_model(
            [
                call_turn([("call-1", "lend_book", '{"isbn":"978-2-07-036822-8"}')]),
                call_turn([("call-2", "lend_book", '{"isbn":42}')]),
                [FinishPart(finish_reason=FinishReason(unified="stop"))],
            ]
        )
        agent = define_agent(name="desk", model=model, tools=[tool], budget=Budget(max_steps=4))

        results: list[ToolResult] = []
        async for event in agent.run("Lend two books."):
            if isinstance(event, ToolResultReported):
                results.append(event.result)

        tools = model.requests[0].tools
        self.assertEqual(tools[0].input_schema if tools else None, LOAN_INPUT.schema)
        self.assertEqual(lent, ["978-2-07-036822-8"])
        self.assertEqual(
            [(r.kind, r.output if r.kind == "value" else code_of(r.output)) for r in results],
            [
                ("value", "lent"),
                ("error", "input_invalid"),
            ],
        )
