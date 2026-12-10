# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/core/test/usage/return-an-image-from-a-tool.test.ts once the pin moves
# (ADR 0026 §7).
"""Return an image from a tool.

Task: let a tool give the model an image besides its JSON answer. The tool returns
`tool_content(parts, output)`: the result is of kind `content`, with `output` (the JSON value)
and `content` (the parts). Tool content is inline only: a part with a `url`, a faulty part, or
tool content from the end tool gives a `tool_failed` result, and the run goes on.

The model is a `ModelPort` written here: model call n streams turn n of a script. A provider
adapter that cannot carry tool content refuses the model call before sending it. A durable run
journals a write tool's tool content as the outcome `attached`, with its output and its parts.
"""

from collections.abc import AsyncIterator, Sequence
from typing import Literal

from lugos.core import (
    AbortSignal,
    AgentEvent,
    Attached,
    Budget,
    FinishPart,
    FinishReason,
    ImagePart,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    RunFinished,
    Save,
    SaveEntry,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContent,
    ToolContext,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    define_agent,
    is_tool_content,
    journal_entry_to_json,
    tool_content,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A model port that answers each model call with the next scripted turn."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns and record every request."""
        self.id = "test:scripted"
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the parts of the next turn."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


def calls(*names: str) -> list[ModelStreamPart]:
    """Return a reply asking for each named tool, with no input."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=f"c{index + 1}", name=name, input="{}") for index, name in enumerate(names)
    ]
    return [*parts, FinishPart(finish_reason=FinishReason(unified="tool-calls"))]


def answer(text: str) -> list[ModelStreamPart]:
    """Return a reply saying `text`."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


# A real 1x1 PNG, base64-encoded.
pixel = ImagePart(
    media_type="image/png",
    data="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
)


def results(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the tool results the events carry."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


def returning(
    name: str, value: ToolContent, effect: Literal["read", "write"] = "read"
) -> Tool[JsonValue]:
    """Return a tool, described by its name, that returns `value`."""

    def execute(_input: JsonValue, _ctx: ToolContext) -> ToolContent:
        return value

    return Tool(
        name=name,
        description=f"Run {name}.",
        input_schema={"type": "object"},
        effect=effect,
        execute=execute,
    )


class ReturnAnImageFromAToolTest(OfflineAsyncTestCase):
    """Tool content: inline parts besides a tool's JSON value."""

    async def test_content_result(self) -> None:
        """given a chart tool returning toolContent with a PNG and a JSON value, and one
        returning an image by URL, when the agent runs, then the model reads a content result
        with both, and the URL gives tool_failed
        """
        plot = returning(
            "plot_sales", tool_content([TextPart(text="Monthly sales:"), pixel], {"months": 12})
        )
        # A URL in tool content would let the tool choose what the provider fetches: refused.
        link = ImagePart(media_type="image/png", url="https://example.test/c.png")
        fetch_chart = returning("fetch_chart", tool_content([link]))
        model = ScriptedModel([calls("plot_sales", "fetch_chart"), answer("Sales peak in June.")])
        agent = define_agent(
            name="analyst", model=model, tools=[plot, fetch_chart], budget=Budget(max_steps=2)
        )

        events = [event async for event in agent.run("How did sales go?")]
        chart, fetched = results(events)

        self.assertEqual(
            chart,
            ToolResult(
                call_id="c1",
                name="plot_sales",
                kind="content",
                output={"months": 12},
                content=(TextPart(text="Monthly sales:"), pixel),
            ),
        )
        self.assertTrue(chart.kind == "content")
        self.assertEqual(fetched.kind, "error")
        assert isinstance(fetched.output, dict)
        self.assertEqual(fetched.output["code"], "tool_failed")
        self.assertIn("tool content is inline only", str(fetched.output["message"]))
        # The next model call carries both results; a provider adapter maps the parts.
        self.assertEqual(model.requests[1].messages[-1], ToolMessage(content=(chart, fetched)))
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output="Sales peak in June."))

        # tool_content brands its value: a look-alike value is a plain JSON value, not tool content.
        made = tool_content([pixel])
        self.assertIsInstance(made, ToolContent)
        self.assertIsNone(made.output)
        self.assertTrue(is_tool_content(made))
        self.assertFalse(is_tool_content({"content": [pixel], "output": None}))

    async def test_journal_attached(self) -> None:
        """given a durable run whose write tool returns toolContent, when it runs, then the
        journal settles the call with the outcome attached, holding the output and the parts
        """
        saves: list[Save] = []

        class Durable:
            """A save port that keeps every save, e.g. as rows of the application's run record."""

            journal = ()

            async def save(self, save: Save) -> Literal["ok"]:
                saves.append(save)
                return "ok"

        render = returning("render_chart", tool_content([pixel], {"filed": True}), "write")
        model = ScriptedModel([calls("render_chart"), answer("Filed.")])
        agent = define_agent(name="filer", model=model, tools=[render], budget=Budget(max_steps=2))

        result = await agent.run("File the sales chart.", durable=Durable()).result

        self.assertEqual(result.stop_reason, "end")
        settle = next(s for s in saves if isinstance(s, SaveEntry) and s.point == "settle")
        self.assertEqual(settle.entry.outcome, Attached(value={"filed": True}, content=(pixel,)))
        outcome = journal_entry_to_json(settle.entry)["outcome"]
        assert isinstance(outcome, dict)
        self.assertEqual(outcome["type"], "attached")
