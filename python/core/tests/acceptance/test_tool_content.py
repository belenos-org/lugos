# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Tool content (M21, ADR 0026 §2): inline parts and a JSON value, a result of kind content."""

from collections.abc import Sequence

from lugos.core import (
    Attached,
    Budget,
    Decision,
    Effect,
    ImagePart,
    JournalEntry,
    Middleware,
    Proceed,
    SaveEntry,
    StepContext,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    define_agent,
    is_tool_content,
    tool_content,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.media import PNG, PNG_DATA, loose_part
from ..support.save_port import SavePortDouble
from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    text_turn,
    tool_turn,
)


def returning(name: str, value: object, effect: Effect = "read") -> Tool[object]:
    """Return a tool that returns `value` whatever its input."""

    def execute(_input: object, _ctx: ToolContext) -> object:
        return value

    return Tool(
        name=name,
        description=f"Returns {name}.",
        input_schema={"type": "object"},
        effect=effect,
        execute=execute,
    )


def failed(result: ToolResult) -> str:
    """Return the message of a `tool_failed` result, or what the result is instead."""
    output = result.output
    if result.kind != "error" or not isinstance(output, dict) or output["code"] != "tool_failed":
        return f"not tool_failed: {result}"
    return str(output["message"])


class ToolContentTest(OfflineAsyncTestCase):
    """A tool returning tool content gives a result of kind content, journaled as attached."""

    async def test_tool_content(self) -> None:
        """FR-PMD4: given a tool returning tool_content([png], {"ok": true}), one returning a
        part with a url, one with a faulty part, and the end tool returning tool content, when a
        durable run calls them, then the first result is kind content with output and content,
        seen by after_tool and journaled as outcome attached, and the next three give tool_failed
        with the reference's text
        """
        link = ImagePart(media_type="image/png", url="https://example.test/a.png")
        svg = loose_part({"type": "image", "mediaType": "image/svg+xml", "data": PNG_DATA})
        chart = (TextPart(text="The chart:"), PNG)
        tools = [
            returning("snap", tool_content(chart, {"ok": True}), "external"),
            returning("link", tool_content([link])),
            returning("bad", tool_content([svg])),
        ]
        seen: list[ToolResult] = []

        def after_tool(_ctx: StepContext, _call: ToolCall, result: ToolResult) -> Decision:
            seen.append(result)
            return Proceed()

        model = ScriptedModel(
            [
                tool_turn([("c1", "snap", "{}"), ("c2", "link", "{}"), ("c3", "bad", "{}")]),
                text_turn(["done"]),
            ]
        )
        durable = SavePortDouble()
        agent = define_agent(
            name="a",
            model=model,
            tools=tools,
            middleware=[Middleware(after_tool=after_tool)],
            budget=Budget(max_steps=2),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        events = await durable.collect(agent.run("Show me", durable=durable))
        snap, url, bad = (event.result for event in events if isinstance(event, ToolResultReported))

        attached = ToolResult(
            call_id="c1", name="snap", kind="content", output={"ok": True}, content=chart
        )
        self.assertEqual(snap, attached)
        self.assertIn(attached, seen)
        settles = [
            each.save.entry
            for each in durable.saves
            if isinstance(each.save, SaveEntry) and each.save.point == "settle"
        ]
        self.assertEqual(
            settles,
            [JournalEntry(key="id-1:1:0", outcome=Attached(value={"ok": True}, content=chart))],
        )
        self.assertEqual(failed(url), "TypeError: tool content is inline only: part 0 holds a url")
        self.assertEqual(
            failed(bad),
            "TypeError: tool content part 0: an image's mediaType must be image/png, image/jpeg,"
            " image/gif or image/webp, not image/svg+xml",
        )
        self.assertEqual(model.requests[1].messages[-1], ToolMessage(content=(snap, url, bad)))

        ending = ScriptedModel([tool_turn([("c1", "answer", "{}")])])
        answering = define_agent(
            name="a",
            model=ending,
            tools=[returning("answer", tool_content([PNG], "shot"))],
            end_on="answer",
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        ended = await collect(answering.run("Answer"))
        answers: Sequence[ToolResult] = [
            event.result for event in ended if isinstance(event, ToolResultReported)
        ]
        self.assertEqual(
            [failed(each) for each in answers],
            ["the end tool cannot return tool content: the run output is JSON"],
        )

    def test_brand(self) -> None:
        """tool_content brands its value: a look-alike value is not tool content."""
        made = tool_content([PNG])
        self.assertIsNone(made.output)
        self.assertEqual(made.content, (PNG,))
        self.assertTrue(is_tool_content(made))
        self.assertFalse(is_tool_content({"content": [PNG], "output": None}))
