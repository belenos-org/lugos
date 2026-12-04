# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/tools/test/usage/report-a-tool-failure-to-the-model.test.ts
"""Report a tool failure to the model.

Task: report an expected failure to the model with a code, without raising: return a `ToolError`.
Only an instance of `ToolError` is one; a plain mapping with the same keys is a value.
"""

from lugos.core import (
    Budget,
    Invalid,
    Issue,
    JsonValue,
    Tool,
    ToolContext,
    ToolError,
    ToolResult,
    ToolResultReported,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model
from lugos.tools import define_tool

from ..support.agents import ANY_OBJECT, call_turn, code_of, text_turn


def is_page(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Check a page: an object with a string title, as `z.object({ title: z.string() })`."""
    if isinstance(value, dict) and isinstance(title := value.get("title"), str):
        page: JsonValue = {"title": title}
        return Valid(value=page)
    return Invalid(issues=(Issue(message="expected a page with a title"),))


class ReportAToolFailureToTheModelTest(OfflineAsyncTestCase):
    """Report a tool failure to the model."""

    async def test_coded_and_plain(self) -> None:
        """FR-RV1: given a tool with an output schema and a size cap that returns
        toolError('tool_failed', …), and one that returns a plain { code, message } object, when
        the model calls both, then the first error reaches the model unchanged, past the schema and
        the cap, the plain object is a value its schema refuses (output_invalid), and isToolError
        tells them apart
        """
        # The message is longer than the size cap of 64 bytes: a coded error is never truncated.
        message = "The catalogue is down; the library restarts it every night at two."
        plain: JsonValue = {"code": "tool_failed", "message": message}

        def fetching(name: str, returned: object) -> Tool[JsonValue]:
            def execute(_input: JsonValue, _ctx: ToolContext) -> object:
                return returned

            return define_tool(
                name=name,
                description="Fetch a book page.",
                input=ANY_OBJECT,
                output=is_page,
                effect="read",
                max_result_bytes=64,
                execute=execute,
            )

        coded = fetching("fetch_coded", ToolError(code="tool_failed", message=message))
        pretending = fetching("fetch_plain", plain)
        model = fake_model(
            [
                call_turn([("call-1", "fetch_coded", "{}"), ("call-2", "fetch_plain", "{}")]),
                text_turn("The catalogue is down, try later."),
            ]
        )
        agent = define_agent(
            name="pages", model=model, tools=[coded, pretending], budget=Budget(max_steps=3)
        )

        results: list[ToolResult] = []
        async for event in agent.run("Fetch the page."):
            if isinstance(event, ToolResultReported):
                results.append(event.result)

        self.assertEqual(
            results[0], ToolResult(call_id="call-1", name="fetch_coded", kind="error", output=plain)
        )
        self.assertEqual((results[1].call_id, results[1].kind), ("call-2", "error"))
        self.assertEqual(code_of(results[1].output), "output_invalid")
        self.assertIsInstance(
            ToolError(code="tool_failed", message="The catalogue is down."), ToolError
        )
        for value in (plain, None, "tool_failed"):
            self.assertNotIsInstance(value, ToolError)
