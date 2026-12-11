# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/text-run.test.ts
# Ports: packages/core/test/acceptance/answers-and-tool-errors.test.ts
# Ports: packages/core/test/acceptance/conversation.test.ts
# Ports: packages/core/test/acceptance/interrupt-resume.test.ts
"""Runs with images and files: input, tool content, conversations and resume (M20)."""

import json
from collections.abc import Sequence

from lugos.core import (
    AgentEvent,
    Approved,
    Attached,
    Budget,
    ContentPart,
    Conversation,
    ConversationExchange,
    Decision,
    Effect,
    FilePart,
    ImagePart,
    Interrupted,
    JournalEntry,
    Middleware,
    Proceed,
    RunFinished,
    SaveEntry,
    StepContext,
    SystemMessage,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    UserMessage,
    define_agent,
    message_to_json,
    run_state_from_json,
    run_state_to_json,
    tool_content,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.conversation_store import ConversationStoreDouble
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


def returning(name: str, value: object, effect: Effect = "read", ask: bool = False) -> Tool[object]:
    """Return a tool that returns `value` whatever its input."""

    def execute(_input: object, _ctx: ToolContext) -> object:
        return value

    return Tool(
        name=name,
        description=f"Returns {name}.",
        input_schema={"type": "object"},
        effect=effect,
        execute=execute,
        needs_approval=ask,
    )


def results(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the tool results the events carry."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


def text_of(result: ToolResult) -> str:
    """Return a result's output as JSON text."""
    return json.dumps(result.output)


class MediaRunsTest(OfflineAsyncTestCase):
    """Images and files through a run (M20, ADR 0025 §4, §5 and §8)."""

    async def test_run_from_parts(self) -> None:
        """FR-MED1: given one string, then the parts [text, image png data, image webp url, file
        pdf data with filename, file pdf url], when agent.run(input) runs with a scripted model,
        then the string gives the same user message as before M20, the parts reach the model
        request unchanged and in order, and the run ends end
        """
        model = ScriptedModel([text_turn(["ok"]), text_turn(["ok"])])
        agent = define_agent(
            name="a",
            instructions="Describe.",
            model=model,
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        )

        self.assertEqual((await agent.run("Hello").result).stop_reason, "end")
        self.assertEqual(
            model.requests[0].messages,
            (SystemMessage(content="Describe."), UserMessage(content=(TextPart(text="Hello"),))),
        )

        parts: list[ContentPart] = [
            TextPart(text="What do these show?"),
            PNG,
            ImagePart(media_type="image/webp", url="https://example.test/a.webp"),
            FilePart(media_type="application/pdf", filename="report.pdf", data="JVBERi0xLjQK"),
            FilePart(media_type="application/pdf", url="https://example.test/report.pdf"),
        ]
        sent = [message_to_json(UserMessage(content=tuple(parts)))]
        result = await agent.run(parts).result
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(
            model.requests[1].messages,
            (SystemMessage(content="Describe."), UserMessage(content=tuple(parts))),
        )
        self.assertEqual([message_to_json(model.requests[1].messages[1])], sent)

    async def test_tool_content(self) -> None:
        """FR-MED9: given a tool returning toolContent([png], {ok: true}), one returning a part
        with a url, one with a faulty part, and the end tool returning tool content, when a
        durable run calls them, then the first result is kind content with output and content,
        seen by afterTool and journaled as outcome attached, and the url part, the faulty part
        and the end tool each give tool_failed naming the rule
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
        snap, url, bad = results(events)

        attached = ToolResult(
            call_id="c1", name="snap", kind="content", output={"ok": True}, content=chart
        )
        self.assertEqual(snap, attached)
        self.assertEqual(next(each for each in seen if each.name == "snap"), attached)
        settles = [
            each.save.entry
            for each in durable.saves
            if isinstance(each.save, SaveEntry) and each.save.point == "settle"
        ]
        self.assertEqual(
            settles,
            [JournalEntry(key="id-1:1:0", outcome=Attached(value={"ok": True}, content=chart))],
        )
        self.assertEqual((url.kind, bad.kind), ("error", "error"))
        self.assertIn('"code": "tool_failed"', text_of(url))
        self.assertIn("tool content is inline only: part 0 holds a url", text_of(url))
        self.assertIn('"code": "tool_failed"', text_of(bad))
        self.assertIn(
            "part 0: an image's mediaType must be image/png, image/jpeg, image/gif or image/webp,"
            " not image/svg+xml",
            text_of(bad),
        )
        self.assertEqual(model.requests[1].messages[-1], ToolMessage(content=(snap, url, bad)))
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output="done"))

        # The end tool's value is the run's JSON output: tool content cannot be one.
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
        reason = "the end tool cannot return tool content: the run output is JSON"
        self.assertEqual(
            results(ended),
            [
                ToolResult(
                    call_id="c1",
                    name="answer",
                    kind="error",
                    output={"code": "tool_failed", "message": reason},
                )
            ],
        )
        self.assertEqual(ended[-1], RunFinished(stop_reason="max_steps"))

    async def test_conversation_of_parts(self) -> None:
        """FR-MED10: given a conversation whose first run input holds an image, when the second
        run starts, then its request holds the first input’s parts before its own input, the
        store keeps them, and a text exchange is unchanged
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        store = ConversationStoreDouble()
        model = ScriptedModel([text_turn(["A chart."]), text_turn(["Rising."]), text_turn(["Hi."])])
        agent = define_agent(
            name="a",
            instructions="Describe.",
            model=model,
            budget=Budget(max_steps=1),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        first = (TextPart(text="What is this?"), PNG)

        await agent.run(first, conversation=Conversation(store=store, id="c1")).result
        await agent.run("Which trend?", conversation=Conversation(store=store, id="c1")).result
        self.assertEqual(
            model.requests[1].messages,
            (
                SystemMessage(content="Describe."),
                UserMessage(content=first),
                model.requests[1].messages[2],
                UserMessage(content=(TextPart(text="Which trend?"),)),
            ),
        )
        self.assertEqual(
            message_to_json(model.requests[1].messages[2]),
            {"role": "assistant", "content": [{"type": "text", "text": "A chart."}]},
        )
        self.assertEqual([each.input for each in store.exchanges["c1"]], [first, "Which trend?"])

        # A text exchange keeps its string input, and comes back as one text part.
        await agent.run("Hello", conversation=Conversation(store=store, id="c2")).result
        self.assertEqual(
            store.exchanges["c2"],
            [ConversationExchange(run_id="id-5", input="Hello", output="Hi.")],
        )

    async def test_resume_with_media(self) -> None:
        """FR-MED14: given a durable run with an inline image in its input and tool content,
        interrupted for approval, when its state is serialized, round-tripped through JSON and
        resumed, then the state is version 1 and the resumed request holds both byte-equal
        """
        tools = [
            returning("snap", tool_content([PNG], "shot")),
            returning("send", "sent", "external", ask=True),
        ]
        model = ScriptedModel(
            [tool_turn([("c1", "snap", "{}"), ("c2", "send", "{}")]), text_turn(["done"])]
        )
        agent = define_agent(
            name="a",
            model=model,
            tools=tools,
            budget=Budget(max_steps=2),
            clock=FixedClock(),
            ids=SequentialIds(),
        )
        input = (TextPart(text="Send the chart"), PNG)
        first = await collect(agent.run(input, durable=SavePortDouble()))
        interrupt = next(event for event in first if isinstance(event, Interrupted))

        state = run_state_from_json(json.loads(json.dumps(run_state_to_json(interrupt.state))))
        self.assertEqual(state.version, 1)
        request_id = state.approvals[0].request_id
        resumed = agent.run(
            resume=state, approvals={request_id: Approved()}, durable=SavePortDouble()
        )
        self.assertEqual((await resumed.result).stop_reason, "end")

        messages = model.requests[1].messages
        user = next(message for message in messages if isinstance(message, UserMessage))
        self.assertEqual(
            json.dumps(message_to_json(user)),
            json.dumps(message_to_json(UserMessage(content=input))),
        )
        tool = next(message for message in messages if isinstance(message, ToolMessage))
        snap = tool.content[0]
        self.assertEqual(snap.content, (PNG,))
        self.assertEqual((snap.kind, snap.output), ("content", "shot"))
