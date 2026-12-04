# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/ask-the-user-a-question.test.ts
"""Ask the user a question.

Task: let a tool ask the user a question before it acts. A tool declares the question up front
with `elicitation(input)`, or asks from inside `execute` by returning `ToolElicitation(...)`.
Either way the run ends interrupted; it resumes with the user's answer as `ctx.answer`.
Guide: packages/core/README.md, API surface, `Tool.elicitation` and `toolElicitation`.
"""

import json
from collections.abc import AsyncIterable, AsyncIterator, Sequence

from lugos.core import (
    UNSET,
    AbortSignal,
    Agent,
    AgentEvent,
    ApprovalRequest,
    Approved,
    Budget,
    Denied,
    Elicitation,
    FinishPart,
    FinishReason,
    JsonValue,
    LugosConfigError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    SerializedRunState,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolElicitation,
    ToolResult,
    ToolResultReported,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A scripted model: model call n streams turn n and keeps the request it received."""

    id = "test:scripted"

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the script."""
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Stream the next turn of the script."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


class SequentialIds:
    """Deterministic ids: `<prefix>1`, `<prefix>2`, …"""

    def __init__(self, prefix: str) -> None:
        """Start the count at zero."""
        self._prefix = prefix
        self._count = 0

    def next(self) -> str:
        """Return the next id."""
        self._count += 1
        return f"{self._prefix}{self._count}"


def call_tool(name: str) -> list[ModelStreamPart]:
    """Return a reply that calls the tool `name`."""
    return [
        ToolCall(call_id="c1", name=name, input="{}"),
        FinishPart(
            finish_reason=FinishReason(unified="tool-calls"),
            usage=ReportedUsage(input_tokens=10, output_tokens=5),
        ),
    ]


def say(text: str) -> list[ModelStreamPart]:
    """Return a text reply."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=10, output_tokens=5),
        ),
    ]


async def results_of(run: AsyncIterable[AgentEvent]) -> list[ToolResult]:
    """Return the tool results of a run."""
    return [event.result async for event in run if isinstance(event, ToolResultReported)]


def store(state: SerializedRunState | None) -> str:
    """Return what the application stores: the state, as JSON text."""
    assert state is not None
    return json.dumps(run_state_to_json(state))


def load(stored: str) -> SerializedRunState:
    """Return the state the application stored."""
    return run_state_from_json(json.loads(stored))


# The question and the shape of its answer use MCP's field names; lugos does not read the schema.
WHICH_SIZE = Elicitation(
    message="Which size do you want?",
    requested_schema={
        "type": "object",
        "properties": {"size": {"type": "string", "enum": ["S", "M", "L"]}},
    },
)


class AskTheUserAQuestionTest(OfflineAsyncTestCase):
    """Ask the user a question."""

    async def test_a_declared_question(self) -> None:
        """given a tool with an elicitation, when the model calls it, then execute does not run
        and the run ends interrupted with the question; resumed with the user’s content, the tool
        runs once with ctx.answer
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        answers: list[object] = []

        def execute(_input: object, ctx: ToolContext) -> JsonValue:
            answers.append(ctx.answer)
            assert ctx.answer is not UNSET
            return {"ordered": ctx.answer}

        order = Tool[object](
            name="order_shirt",
            description="Order a shirt in the size the user picks.",
            input_schema={"type": "object"},
            effect="write",
            elicitation=lambda _input: WHICH_SIZE,
            execute=execute,
        )

        def shop(model: ModelPort) -> Agent:
            return define_agent(
                name="shop",
                model=model,
                tools=[order],
                budget=Budget(max_steps=3),
                ids=SequentialIds("shop-"),
            )

        asked = (
            await shop(ScriptedModel([call_tool("order_shirt")])).run("Order me a shirt.").result
        )
        self.assertEqual(answers, [])
        self.assertEqual(asked.stop_reason, "interrupted")
        assert asked.state is not None
        self.assertEqual(
            asked.state.approvals,
            (
                ApprovalRequest(
                    request_id="shop-3",
                    reason="order_shirt needs an answer",
                    call=ToolCall(call_id="c1", name="order_shirt", input="{}"),
                    effect="write",
                    elicitation=WHICH_SIZE,
                ),
            ),
        )
        stored = store(asked.state)

        second = ScriptedModel([say("Your size M shirt is ordered.")])
        content: JsonValue = {"size": "M"}
        results = await results_of(
            shop(second).run(resume=load(stored), approvals={"shop-3": Approved(content=content)})
        )
        self.assertEqual(answers, [content])
        self.assertEqual(
            results,
            [
                ToolResult(
                    call_id="c1", name="order_shirt", kind="value", output={"ordered": content}
                )
            ],
        )

        # An approval without content, or with an edited input, does not answer a question.
        agent = shop(ScriptedModel([]))
        with self.assertRaises(LugosConfigError):
            agent.run(resume=load(stored), approvals={"shop-3": Approved()})
        with self.assertRaises(LugosConfigError):
            agent.run(resume=load(stored), approvals={"shop-3": Approved(input={"size": "L"})})

        # A user who declines: the tool does not run and the model learns the tool call was denied.
        declined = await results_of(
            shop(ScriptedModel([say("No shirt then.")])).run(
                resume=load(stored),
                approvals={"shop-3": Denied(reason="changed my mind", action="decline")},
            )
        )
        self.assertEqual(len(answers), 1)
        self.assertEqual(
            declined,
            [
                ToolResult(
                    call_id="c1",
                    name="order_shirt",
                    kind="denied",
                    output={"code": "denied", "message": "changed my mind"},
                )
            ],
        )

    async def test_a_question_from_execute(self) -> None:
        """given a tool that asks from inside execute with toolElicitation and a carry, when it is
        resumed approved, then execute runs again with ctx.answer and ctx.carry, under the same
        idempotency key
        """
        seen: list[dict[str, JsonValue]] = []

        def execute(_input: object, ctx: ToolContext) -> "JsonValue | ToolElicitation":
            entry: dict[str, JsonValue] = {"key": ctx.idempotency_key}
            if ctx.answer is not UNSET:
                entry["answer"] = ctx.answer
            if ctx.carry is not UNSET:
                entry["carry"] = ctx.carry
            seen.append(entry)
            if ctx.answer is UNSET:
                # The remote service proposes other times; the carry keeps its hold reference.
                return ToolElicitation(
                    elicitation=Elicitation(
                        message="19:00 is full. Is 20:30 fine?",
                        requested_schema={"type": "object"},
                    ),
                    carry={"hold": "H-77"},
                )
            assert ctx.carry is not UNSET
            return {"booked": ctx.carry, "answer": ctx.answer}

        book = Tool[object](
            name="book_table",
            description="Book a table; the restaurant may ask for another time.",
            input_schema={"type": "object"},
            effect="external",
            execute=execute,
        )

        def restaurant(model: ModelPort) -> Agent:
            return define_agent(
                name="restaurant",
                model=model,
                tools=[book],
                budget=Budget(max_steps=3),
                ids=SequentialIds("r-"),
            )

        first = await (
            restaurant(ScriptedModel([call_tool("book_table")])).run("A table at 19:00.").result
        )
        assert first.state is not None
        self.assertEqual(
            first.state.approvals,
            (
                ApprovalRequest(
                    request_id="r-3",
                    reason="book_table needs an answer",
                    call=ToolCall(call_id="c1", name="book_table", input="{}"),
                    effect="external",
                    elicitation=Elicitation(
                        message="19:00 is full. Is 20:30 fine?",
                        requested_schema={"type": "object"},
                    ),
                    carry={"hold": "H-77"},
                ),
            ),
        )

        results = await results_of(
            restaurant(ScriptedModel([say("Booked for 20:30.")])).run(
                resume=load(store(first.state)),
                approvals={"r-3": Approved(content={"ok": True})},
            )
        )
        self.assertEqual(
            seen,
            [
                {"key": "r-1:1:0"},
                {"key": "r-1:1:0", "answer": {"ok": True}, "carry": {"hold": "H-77"}},
            ],
        )
        self.assertEqual(
            results,
            [
                ToolResult(
                    call_id="c1",
                    name="book_table",
                    kind="value",
                    output={"booked": {"hold": "H-77"}, "answer": {"ok": True}},
                )
            ],
        )

    async def test_a_lookalike_is_a_value(self) -> None:
        """given a plain object with the fields of an ask, when a tool returns it, then it is an
        ordinary value: only toolElicitation asks
        """
        lookalike: JsonValue = {
            "elicitation": {
                "message": WHICH_SIZE.message,
                "requestedSchema": WHICH_SIZE.requested_schema,
            },
            "carry": None,
        }
        self.assertNotIsInstance(lookalike, ToolElicitation)
        self.assertIsInstance(ToolElicitation(elicitation=WHICH_SIZE), ToolElicitation)

        echo = Tool[object](
            name="echo",
            description="Return a stored form.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda _input, _ctx: lookalike,
        )
        run = define_agent(
            name="forms",
            model=ScriptedModel([call_tool("echo"), say("Here it is.")]),
            tools=[echo],
            budget=Budget(max_steps=2),
        ).run("Show the form.")
        self.assertEqual(
            await results_of(run),
            [ToolResult(call_id="c1", name="echo", kind="value", output=lookalike)],
        )
        self.assertEqual((await run.result).stop_reason, "end")
