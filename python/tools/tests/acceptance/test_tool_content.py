# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Tool content from `define_tool` (M21, ADR 0026 §2; ADR 0025 §4).

`define_tool` recognises tool content and validates and caps its `output` only, so a valid output
passes with its parts and an invalid one gives `output_invalid`.
"""

from lugos.core import (
    ImagePart,
    Invalid,
    Issue,
    JsonValue,
    TextPart,
    Tool,
    ToolContext,
    ToolResult,
    Valid,
    tool_content,
)
from lugos.testing import OfflineAsyncTestCase
from lugos.tools import define_tool

from ..support.agents import ANY_OBJECT, call_once, code_of

PIXEL = ImagePart(
    media_type="image/png",
    data="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
)
PARTS = (TextPart(text="Shelf B12."), PIXEL)


def shelf(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Check a shelf, as `z.object({ shelf: z.string().trim() })`: the string trimmed."""
    if isinstance(value, dict) and isinstance(found := value.get("shelf"), str):
        checked: JsonValue = {"shelf": found.strip()}
        return Valid(value=checked)
    return Invalid(issues=(Issue(message="expected a string shelf"),))


def scan(output: JsonValue, seen: list[JsonValue] | None = None) -> Tool[JsonValue]:
    """Return a tool giving tool content with `output`; `seen` gets what its check sees."""

    def check(value: JsonValue) -> Valid[JsonValue] | Invalid:
        if seen is not None:
            seen.append(value)
        return shelf(value)

    def execute(_input: JsonValue, _ctx: ToolContext) -> object:
        return tool_content(PARTS, output)

    return define_tool(
        name="scan",
        description="Scans a shelf.",
        input=ANY_OBJECT,
        output=check,
        effect="read",
        execute=execute,
    )


async def result_of(tool: Tool[JsonValue]) -> ToolResult:
    """Return the result the model receives for one call of `tool`."""
    called = await call_once(tool)
    [result] = called.results
    return result


class ToolContentTest(OfflineAsyncTestCase):
    """Tool content from define_tool."""

    async def test_tool_content(self) -> None:
        """FR-PMD4: given define_tool with an output validator whose execute returns tool content,
        with a valid output and then an invalid one, when a run calls it, then the validator sees
        the output only, the valid one passes as a content result with the validated output and
        its parts kept, and the invalid one gives output_invalid
        """
        seen: list[JsonValue] = []
        valid = await result_of(scan({"shelf": "  B12  "}, seen))
        self.assertEqual(seen, [{"shelf": "  B12  "}])
        self.assertEqual(
            valid,
            ToolResult(
                call_id="call-1",
                name="scan",
                kind="content",
                output={"shelf": "B12"},
                content=PARTS,
            ),
        )
        invalid = await result_of(scan({"shelf": 12}))
        self.assertEqual((invalid.kind, code_of(invalid.output)), ("error", "output_invalid"))

    async def test_tool_content_from_define_tool(self) -> None:
        """FR-MED9: given a defineTool with an output schema whose execute returns tool content,
        with a valid output and then an invalid one, when the tool runs, then the schema validates
        the output only: the valid one gives a content result with the validated output and the
        parts, the invalid one output_invalid
        """
        self.assertEqual(
            await result_of(scan({"shelf": "  B12  "})),
            ToolResult(
                call_id="call-1",
                name="scan",
                kind="content",
                output={"shelf": "B12"},
                content=PARTS,
            ),
        )
        invalid = await result_of(scan({"shelf": 12}))
        self.assertEqual(invalid.kind, "error")
        self.assertEqual(code_of(invalid.output), "output_invalid")
