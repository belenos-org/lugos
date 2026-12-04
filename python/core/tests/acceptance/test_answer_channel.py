# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/answer-channel.test.ts
"""The answer channel (ADR 0007, section 1): tool choice, the end tool and tool-only mode."""

import asyncio
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Literal

from lugos.core import (
    UNSET,
    Agent,
    AgentEvent,
    Approved,
    AssistantMessage,
    Budget,
    Decision,
    Denied,
    Deny,
    Guide,
    JsonValue,
    LugosConfigError,
    Middleware,
    ModelRequest,
    ModelStreamPart,
    NamedTool,
    OutputSchema,
    Proceed,
    RunFailed,
    RunFinished,
    SerializedRunState,
    StepContext,
    TextDelta,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolCalled,
    ToolChoice,
    ToolContext,
    ToolResult,
    UsageReported,
    define_agent,
    message_to_json,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import (
    FixedClock,
    ScriptedModel,
    SequentialIds,
    collect,
    schema,
    text_turn,
    tool_turn,
)

Turns = Sequence[Sequence[ModelStreamPart]]
Needs = bool | Callable[[str, ToolContext], bool]


def is_card(value: JsonValue) -> str | None:
    """Return the text of a card input."""
    if isinstance(value, dict) and isinstance(value.get("text"), str):
        text = value["text"]
        assert isinstance(text, str)
        return text
    return None


@dataclass
class Toolbox:
    """The tools of the answer channel: `search`, `answer` (which may need approval), `publish`."""

    needs: Needs = False
    before_first: "asyncio.Event | None" = None
    ran: list[str] = field(default_factory=list[str])

    def tools(self) -> list[Tool[str]]:
        """Return the three tools, recording what runs in `ran`."""

        def search(_input: object, _ctx: ToolContext) -> JsonValue:
            self.ran.append("search")
            return {"passages": ["p1"]}

        async def answer(text: str, _ctx: ToolContext) -> JsonValue:
            self.ran.append(f"answer:{text}")
            if text == "first" and self.before_first is not None:
                await self.before_first.wait()
            if text == "second" and self.before_first is not None:
                self.before_first.set()
            return {"card": text}

        def publish(_input: object, _ctx: ToolContext) -> JsonValue:
            self.ran.append("publish")
            return "published"

        return [
            Tool(
                name="search",
                description="Searches.",
                input_schema={"type": "object"},
                effect="read",
                execute=search,
            ),
            Tool(
                name="answer",
                description="Answers with a card.",
                input_schema={"type": "object", "properties": {"text": {"type": "string"}}},
                validate=schema(is_card, "text must be a string"),
                effect="read",
                needs_approval=self.needs,
                execute=answer,
            ),
            Tool(
                name="publish",
                description="Publishes.",
                input_schema={"type": "object"},
                effect="external",
                needs_approval=True,
                execute=publish,
            ),
        ]


def answering(
    turns: Turns,
    *,
    text_mode: bool = False,
    max_steps: int = 4,
    box: Toolbox | None = None,
    tool_choice: ToolChoice | None = None,
    middleware: Sequence[Middleware] = (),
) -> tuple[Agent, ScriptedModel, list[str]]:
    """Return an agent over a scripted model; `end_on="answer"` unless `text_mode`."""
    model = ScriptedModel(turns)
    box = box or Toolbox()
    agent = define_agent(
        name="reader",
        model=model,
        tools=box.tools(),
        budget=Budget(max_steps=max_steps),
        clock=FixedClock(),
        ids=SequentialIds(),
        end_on=None if text_mode else "answer",
        tool_choice=tool_choice,
        middleware=middleware,
    )
    return agent, model, box.ran


def with_text(text: str, turn: Sequence[ModelStreamPart]) -> list[ModelStreamPart]:
    """Put a text delta before a turn."""
    return [TextDeltaPart(delta=text), *turn]


SEARCH_TURN = with_text("Let me look.", tool_turn([("c1", "search", "{}")]))


def answer_turn(text: str, call_id: str = "c2") -> list[ModelStreamPart]:
    """Return a reply that calls `answer` with a card text."""
    return with_text("Here it is.", tool_turn([(call_id, "answer", json.dumps({"text": text}))]))


def deltas(events: Sequence[AgentEvent]) -> list[AgentEvent]:
    """Return the text deltas of a run."""
    return [event for event in events if isinstance(event, TextDelta)]


def ends(events: Sequence[AgentEvent]) -> list[AgentEvent]:
    """Return the terminal events of a run."""
    return [event for event in events if isinstance(event, (RunFinished, RunFailed))]


def last_message(request: ModelRequest) -> str:
    """Return the JSON text of a request's last message."""
    return json.dumps(message_to_json(request.messages[-1]))


def round_trip(state: SerializedRunState | None) -> SerializedRunState:
    """Return a state through a JSON round trip."""
    assert state is not None
    return run_state_from_json(json.loads(json.dumps(run_state_to_json(state))))


class AnswerChannelTest(OfflineAsyncTestCase):
    """The answer channel."""

    async def test_tool_choice(self) -> None:
        """FR-TC1: given an agent with a search and an answer tool without toolChoice, with
        endOn: 'answer' and no toolChoice, with endOn and toolChoice: 'auto', and with endOn and a
        named choice of answer, when each runs a script that calls search then answer, then every
        ModelRequest has toolChoice 'auto', 'required', 'auto' and the named choice respectively
        """
        named = NamedTool(name="answer")
        cases: list[tuple[bool, ToolChoice | None, ToolChoice, Turns]] = [
            (True, None, "auto", [SEARCH_TURN, answer_turn("done"), text_turn(["Done."])]),
            (False, None, "required", [SEARCH_TURN, answer_turn("done")]),
            (False, "auto", "auto", [SEARCH_TURN, answer_turn("done")]),
            (False, named, named, [SEARCH_TURN, answer_turn("done")]),
        ]
        for text_mode, choice, expected, turns in cases:
            with self.subTest(expected=expected):
                agent, model, _ = answering(turns, text_mode=text_mode, tool_choice=choice)
                result = await agent.run("What is lugos?").result
                self.assertEqual(result.stop_reason, "end")
                self.assertEqual(len(model.requests), len(turns))
                for request in model.requests:
                    self.assertEqual(request.tool_choice, expected)

    async def test_refused_configurations(self) -> None:
        """FR-TC2: given toolChoice: 'required' without endOn, a named choice without endOn,
        endOn with a named choice of search, endOn naming an unknown tool, endOn with output,
        endOn with toolChoice: 'none' and endOn with streamText: 'live', then endOn with
        streamText omitted and 'held', when defineAgent is called, then the first seven throw
        LugosConfigError naming the offending option with no model call, and the last two build
        and emit no text.delta
        """
        model = ScriptedModel([])
        tools = Toolbox().tools()
        output = OutputSchema(schema={"type": "object"}, validate=schema(is_card, "not a card"))

        def build(
            end_on: str | None = None,
            tool_choice: ToolChoice | None = None,
            stream_text: Literal["live"] | None = None,
            structured: bool = False,
        ) -> Callable[[], Agent]:
            return lambda: define_agent(
                name="reader",
                model=model,
                tools=tools,
                budget=Budget(max_steps=2),
                end_on=end_on,
                tool_choice=tool_choice,
                stream_text=stream_text,
                output=output if structured else None,
            )

        refused: list[tuple[str, Callable[[], Agent]]] = [
            ("toolChoice", build(tool_choice="required")),
            ("toolChoice", build(tool_choice=NamedTool(name="answer"))),
            ("toolChoice", build(end_on="answer", tool_choice=NamedTool(name="search"))),
            ("endOn", build(end_on="reply")),
            ("output", build(end_on="answer", structured=True)),
            ("toolChoice", build(end_on="answer", tool_choice="none")),
            ("streamText", build(end_on="answer", stream_text="live")),
        ]
        for option, make in refused:
            with self.subTest(option=option), self.assertRaisesRegex(LugosConfigError, option):
                make()
        self.assertEqual(model.requests, [])

        for stream_text in (None, "held"):
            with self.subTest(stream_text=stream_text):
                agent = define_agent(
                    name="reader",
                    model=ScriptedModel([answer_turn("done")]),
                    tools=Toolbox().tools(),
                    budget=Budget(max_steps=4),
                    end_on="answer",
                    stream_text="held" if stream_text else None,
                )
                events = await collect(agent.run("Answer."))
                self.assertEqual(deltas(events), [])
                self.assertEqual(
                    events[-1], RunFinished(stop_reason="end", output={"card": "done"})
                )

    async def test_end_tool(self) -> None:
        """FR-TC3: given endOn: 'answer', search and an answer tool with an output schema, and
        variants with maxSteps: 2, a double answer call, an answer edited on approval and a batch
        with a publish needing approval resumed after a JSON round trip, when each runs, then each
        ends with end and the answer tool's value as output, with no extra model call and no
        text.delta
        """
        agent, model, _ = answering([SEARCH_TURN, answer_turn("main")])
        run = agent.run("What is lugos?")
        events = await collect(run)
        self.assertEqual(len(model.requests), 2)
        self.assertEqual(ends(events), [RunFinished(stop_reason="end", output={"card": "main"})])
        self.assertEqual((await run.result).output, {"card": "main"})
        self.assertEqual(deltas(events), [])

        short, _, _ = answering([SEARCH_TURN, answer_turn("last step")], max_steps=2)
        result = await short.run("Quick.").result
        self.assertEqual((result.stop_reason, result.output), ("end", {"card": "last step"}))

        box = Toolbox(before_first=asyncio.Event())
        twice, _, ran = answering(
            [
                tool_turn(
                    [("c1", "answer", '{"text":"first"}'), ("c2", "answer", '{"text":"second"}')]
                )
            ],
            box=box,
        )
        doubled = await twice.run("Twice.").result
        self.assertEqual(ran, ["answer:first", "answer:second"])
        self.assertEqual((doubled.stop_reason, doubled.output), ("end", {"card": "second"}))

        edited, edited_model, _ = answering([answer_turn("draft", "c1")], box=Toolbox(needs=True))
        paused = await edited.run("Draft.").result
        self.assertEqual(paused.stop_reason, "interrupted")
        assert paused.state is not None
        approvals = {paused.state.approvals[0].request_id: Approved(input={"text": "final"})}
        resumed = await edited.run(resume=paused.state, approvals=approvals).result
        self.assertEqual((resumed.stop_reason, resumed.output), ("end", {"card": "final"}))
        self.assertEqual(len(edited_model.requests), 1)

        batch, batch_model, batch_ran = answering(
            [tool_turn([("c1", "answer", '{"text":"batched"}'), ("c2", "publish", "{}")])]
        )
        saved = round_trip((await batch.run("Publish.").result).state)
        self.assertEqual(saved.end_output, {"card": "batched"})
        publish_id = saved.approvals[0].request_id
        for answer in (Approved(), Denied()):
            with self.subTest(answer=answer):
                after = await collect(batch.run(resume=saved, approvals={publish_id: answer}))
                self.assertEqual(
                    ends(after), [RunFinished(stop_reason="end", output={"card": "batched"})]
                )
                self.assertEqual(deltas(after), [])
        self.assertEqual(len(batch_model.requests), 1)
        self.assertEqual(batch_ran, ["answer:batched", "publish"])

    async def test_refused_answers(self) -> None:
        """FR-TC4: given endOn: 'answer' with a first answer refused by its schema, denied by
        afterTool, guided by afterTool or guided by beforeTool, and a later valid answer every hook
        lets through, when they run, then the first result goes back to the model, no output is a
        feedback or a reason, and each ends with end only after the later valid answer
        """

        def once_after(first: Decision) -> Middleware:
            consulted = [0]

            def decide(_ctx: StepContext, _call: ToolCall, _result: ToolResult) -> Decision:
                consulted[0] += 1
                return first if consulted[0] == 1 else Proceed()

            return Middleware(after_tool=decide)

        def once_before(first: Decision) -> Middleware:
            consulted = [0]

            def decide(_ctx: StepContext, _call: ToolCall) -> Decision:
                consulted[0] += 1
                return first if consulted[0] == 1 else Proceed()

            return Middleware(before_tool=decide)

        cases: list[tuple[str, Sequence[Middleware], str, str]] = [
            ("schema", (), '{"text":3}', "input_invalid"),
            ("afterTool deny", [once_after(Deny(reason="R-deny"))], '{"text":"early"}', "R-deny"),
            (
                "afterTool guide",
                [once_after(Guide(feedback="F-after"))],
                '{"text":"early"}',
                "F-after",
            ),
            (
                "beforeTool guide",
                [once_before(Guide(feedback="F-before"))],
                '{"text":"early"}',
                "F-before",
            ),
        ]
        for label, middleware, text, mark in cases:
            with self.subTest(label):
                agent, model, _ = answering(
                    [tool_turn([("c1", "answer", text)]), answer_turn("late")],
                    middleware=middleware,
                )
                result = await agent.run(label).result
                self.assertEqual(len(model.requests), 2)
                self.assertIn(mark, last_message(model.requests[1]))
                self.assertEqual((result.stop_reason, result.output), ("end", {"card": "late"}))

    async def test_text_without_tool_call(self) -> None:
        """FR-TC5: given endOn: 'answer' and a complete reply holding text and no tool call, with
        no middleware and with an afterModel middleware that proceeds, when it runs, then no
        text.delta is emitted, the usage event comes before run.error tool_call_missing, no tool
        runs and RunResult.output is undefined
        """
        proceeding = Middleware(after_model=lambda _ctx, _reply: Proceed())
        for middleware in ((), (proceeding,)):
            with self.subTest(hooks=len(middleware)):
                agent, _, ran = answering(
                    [text_turn(["The answer ", "is 42."])], middleware=middleware
                )
                run = agent.run("What is the answer?")
                events = await collect(run)
                self.assertEqual(deltas(events), [])
                self.assertIsInstance(events[-2], UsageReported)
                last = events[-1]
                assert isinstance(last, RunFailed)
                self.assertEqual(last.error.code, "tool_call_missing")
                self.assertFalse(any(isinstance(event, ToolCalled) for event in events))
                self.assertEqual(ran, [])
                result = await run.result
                self.assertIs(result.output, UNSET)
                self.assertEqual(
                    None if result.error is None else result.error.code, ("tool_call_missing")
                )

    async def test_guided_prose(self) -> None:
        """FR-TC6: given endOn: 'answer', a model that first replies with text only then calls
        answer, and an afterModel middleware that guides any reply without tool calls, when it
        runs, then no text.delta is emitted, the second request holds the feedback and not the
        first reply's text, and the run ends with end and the answer value
        """

        def guide(_ctx: StepContext, reply: AssistantMessage) -> Decision:
            if any(isinstance(part, ToolCall) for part in reply.content):
                return Proceed()
            return Guide(feedback="Call the answer tool.")

        agent, model, _ = answering(
            [text_turn(["SENTINEL prose"]), answer_turn("card")],
            middleware=[Middleware(after_model=guide)],
        )
        events = await collect(agent.run("Answer."))
        self.assertEqual(deltas(events), [])
        second = json.dumps([message_to_json(m) for m in model.requests[1].messages])
        self.assertIn("Call the answer tool.", second)
        self.assertNotIn("SENTINEL", second)
        self.assertEqual(events[-1], RunFinished(stop_reason="end", output={"card": "card"}))

    async def test_reply_order_across_a_resume(self) -> None:
        """keeps reply order across a resume: an end tool call approved later wins over an
        earlier one, not over a guided one (Regression: M4 T2b, 307b7dc)
        """

        def guide_third(_ctx: StepContext, call: ToolCall) -> Decision:
            return Guide(feedback="Not now.") if call.call_id == "c3" else Proceed()

        agent, _, _ = answering(
            [
                tool_turn(
                    [
                        ("c1", "answer", '{"text":"early"}'),
                        ("c2", "answer", '{"text":"approved"}'),
                        ("c3", "answer", '{"text":"guided"}'),
                    ]
                )
            ],
            box=Toolbox(needs=lambda text, _ctx: text == "approved"),
            middleware=[Middleware(before_tool=guide_third)],
        )
        saved = round_trip((await agent.run("Three answers.").result).state)
        self.assertEqual(saved.end_output, {"card": "early"})
        approvals = {saved.approvals[0].request_id: Approved()}
        resumed = await agent.run(resume=saved, approvals=approvals).result
        self.assertEqual((resumed.stop_reason, resumed.output), ("end", {"card": "approved"}))
