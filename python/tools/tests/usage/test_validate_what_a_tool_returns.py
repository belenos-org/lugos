# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/validate-what-a-tool-returns.test.ts
"""Validate what a tool returns.

Task: validate what a tool returns, so the model never receives a value you did not mean to send.
The output validator is a `Validator`: it gets the returned value and gives the value the model
receives, synchronously or not.
"""

import asyncio
import re
from collections.abc import Callable

from lugos.core import Invalid, Issue, JsonValue, Tool, ToolContext, Valid
from lugos.testing import OfflineAsyncTestCase
from lugos.tools import define_tool

from ..support.agents import ANY_OBJECT, call_once, code_of


def is_whole_number(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Check an integer, as `z.number().int()`."""
    if isinstance(value, int) and not isinstance(value, bool):
        return Valid(value=value)
    return Invalid(issues=(Issue(message="expected an integer"),))


def is_shelf(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Check a shelf: a string `shelf`, trimmed, and a number `floor` defaulting to 0."""
    if isinstance(value, dict) and isinstance(shelf := value.get("shelf"), str):
        floor = value.get("floor", 0)
        if isinstance(floor, (int, float)) and not isinstance(floor, bool):
            checked: JsonValue = {"shelf": shelf.strip(), "floor": floor}
            return Valid(value=checked)
    return Invalid(issues=(Issue(message="expected a shelf"),))


async def known_shelf(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Check a shelf asynchronously, as a hand-written validator that consults a
    service would.
    """
    await asyncio.sleep(0)
    if isinstance(value, str) and re.fullmatch(r"[A-Z]\d+", value.strip()):
        return Valid(value=value.strip())
    return Invalid(issues=(Issue(message="not a known shelf"),))


def returning(value: object) -> Callable[[JsonValue, ToolContext], object]:
    """Return an `execute` that returns `value`."""

    def execute(_input: JsonValue, _ctx: ToolContext) -> object:
        return value

    return execute


class ValidateWhatAToolReturnsTest(OfflineAsyncTestCase):
    """Validate what a tool returns."""

    async def test_refused_value(self) -> None:
        """FR-TL2: given a tool with an output schema that returns a value the schema refuses, when
        it runs, then the model receives an output_invalid error result that does not contain the
        value, and the run continues
        """
        count = define_tool(
            name="count_copies",
            description="Count the copies of a book.",
            input=ANY_OBJECT,
            output=is_whole_number,
            effect="read",
            execute=returning("internal: shelf B, vault code 0000"),  # a bug that would leak
        )

        called = await call_once(count)

        self.assertEqual(
            [(r.kind, code_of(r.output)) for r in called.results], [("error", "output_invalid")]
        )
        self.assertNotIn("vault code", repr(called.model.requests[1].messages))
        self.assertEqual((called.result.stop_reason, called.result.output), ("end", "Done."))

    async def test_nothing_returned(self) -> None:
        """given a tool with an output schema whose execute returns nothing, when it runs, then the
        model receives output_invalid, not an empty value
        """
        shelf = define_tool(
            name="shelf_of",
            description="Where a book is shelved.",
            input=ANY_OBJECT,
            output=is_shelf,
            effect="read",
            execute=returning(None),  # a bug: the lookup forgot to return
        )

        called = await call_once(shelf)

        self.assertEqual(
            [(r.kind, code_of(r.output)) for r in called.results], [("error", "output_invalid")]
        )

    async def test_transforming_validators(self) -> None:
        """given output schemas that transform the value, a zod schema that trims and defaults or a
        hand-written validator whose validate is asynchronous, when the tool returns, then the
        model receives the validated value, not the raw one, or output_invalid when the validator
        refuses
        """
        shelf = define_tool(
            name="shelf_of",
            description="Where a book is shelved.",
            input=ANY_OBJECT,
            output=is_shelf,
            effect="read",
            execute=returning({"shelf": "  B12  "}),
        )

        trimmed = await call_once(shelf)  # the validator trims and fills the default

        self.assertEqual(
            [(r.kind, r.output) for r in trimmed.results], [("value", {"shelf": "B12", "floor": 0})]
        )

        def shelf_of(returned: str) -> Tool[JsonValue]:
            return define_tool(
                name="shelf_of",
                description="Where a book is shelved.",
                input=ANY_OBJECT,
                output=known_shelf,
                effect="read",
                execute=returning(returned),
            )

        known = await call_once(shelf_of(" B12 "))
        unknown = await call_once(shelf_of("the basement"))

        self.assertEqual([(r.kind, r.output) for r in known.results], [("value", "B12")])
        self.assertEqual(
            [(r.kind, code_of(r.output)) for r in unknown.results], [("error", "output_invalid")]
        )
