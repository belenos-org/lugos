# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/answers-and-tool-errors.test.ts
"""Answer-form approvals and coded tool errors (ADR 0004, sections 1, 2 and 4)."""

from collections.abc import Sequence
from dataclasses import dataclass

from lugos.core import (
    Agent,
    AgentEvent,
    ApprovalAnswer,
    Approved,
    AssistantMessage,
    Budget,
    Decision,
    Denied,
    Deny,
    JsonValue,
    Message,
    Middleware,
    ModelStreamPart,
    Proceed,
    RunResult,
    StepContext,
    Tool,
    ToolCall,
    ToolContext,
    ToolError,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    define_agent,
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


def results(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the tool results the events carry."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


@dataclass(frozen=True)
class Mail:
    """A validated mail."""

    to: str


@dataclass
class Mailer:
    """An agent whose `send` tool needs approval, its model and the mails it sent."""

    agent: Agent
    model: ScriptedModel
    executed: list[Mail]


def mailer(turns: Sequence[Sequence[ModelStreamPart]]) -> Mailer:
    """Return an agent whose `send` tool needs approval and accepts only a string `to`."""
    executed: list[Mail] = []

    def check(value: JsonValue) -> Mail | None:
        if isinstance(value, dict) and isinstance(value.get("to"), str):
            return Mail(str(value["to"]))
        return None

    def execute(input: Mail, _ctx: ToolContext) -> JsonValue:
        executed.append(input)
        return f"sent to {input.to}"

    send = Tool(
        name="send",
        description="Sends a mail.",
        input_schema={"type": "object", "properties": {"to": {"type": "string"}}},
        effect="external",
        needs_approval=True,
        validate=schema(check, "to must be a string"),
        execute=execute,
    )
    model = ScriptedModel(turns)
    agent = define_agent(
        name="mailer",
        model=model,
        tools=[send],
        budget=Budget(max_steps=3),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    return Mailer(agent, model, executed)


@dataclass
class Answered:
    """A resumed run: the mails sent, its events, what the model received and its result."""

    executed: list[Mail]
    events: list[AgentEvent]
    sent: tuple[Message, ...]
    result: RunResult


async def answered(answer: ApprovalAnswer) -> Answered:
    """Interrupt a run on `send`, then resume it on a new agent with `answer`."""
    first = mailer([tool_turn([("c1", "send", '{"to":"ops"}')])])
    paused = await first.agent.run("Mail ops.").result
    assert paused.state is not None, "not interrupted"
    state = run_state_from_json(run_state_to_json(paused.state))
    request = state.approvals[0]
    second = mailer([text_turn(["Done."])])
    run = second.agent.run(resume=state, approvals={request.request_id: answer})
    events = await collect(run)
    sent = second.model.requests[0].messages if second.model.requests else ()
    return Answered(second.executed, events, sent, await run.result)


class AnswersTest(OfflineAsyncTestCase):
    """Answers to approval requests."""

    async def test_edited_input(self) -> None:
        """FR-I4: given an approved answer with an edited input, valid then invalid, when the run
        resumes, then the tool runs with the edited input and the model receives { editedInput,
        output }; an invalid edit gives an error result with code input_invalid
        """
        valid = await answered(Approved(input={"to": "sales"}))
        self.assertEqual(valid.executed, [Mail("sales")])
        edited = ToolResult(
            call_id="c1",
            name="send",
            kind="value",
            output={"editedInput": {"to": "sales"}, "output": "sent to sales"},
        )
        self.assertEqual(results(valid.events), [edited])
        self.assertEqual(valid.sent[-1], ToolMessage(content=(edited,)))
        # The model's original tool call stays in the transcript unchanged.
        self.assertEqual(
            valid.sent[-2],
            AssistantMessage(content=(ToolCall(call_id="c1", name="send", input='{"to":"ops"}'),)),
        )
        self.assertEqual(valid.result.stop_reason, "end")

        invalid = await answered(Approved(input={"to": 42}))
        self.assertEqual(invalid.executed, [])
        self.assertEqual(
            results(invalid.events),
            [
                ToolResult(
                    call_id="c1",
                    name="send",
                    kind="error",
                    output={
                        "code": "input_invalid",
                        "message": "Invalid input: to must be a string",
                    },
                )
            ],
        )
        self.assertEqual(invalid.result.stop_reason, "end")

    async def test_denied_reason(self) -> None:
        """FR-I5: given a denied answer with a reason, when the run resumes, then the tool result
        sent to the model contains that reason
        """
        denied = await answered(Denied(reason="Ops is on holiday."))
        self.assertEqual(denied.executed, [])
        result = ToolResult(
            call_id="c1",
            name="send",
            kind="denied",
            output={"code": "denied", "message": "Ops is on holiday."},
        )
        self.assertEqual(denied.sent[-1], ToolMessage(content=(result,)))

        unexplained = await answered(Denied())
        self.assertEqual(
            results(unexplained.events),
            [
                ToolResult(
                    call_id="c1",
                    name="send",
                    kind="denied",
                    output={"code": "denied", "message": "The approver denied this call."},
                )
            ],
        )


class CodedToolErrorsTest(OfflineAsyncTestCase):
    """Coded tool errors."""

    async def test_coded_errors(self) -> None:
        """FR-I6: given a tool that throws, a tool that returns toolError(tool_timeout, …), an
        unknown tool name and a denied call, when their results go back to the model, then each
        output is { code, message } with tool_failed, tool_timeout, unknown_tool and denied
        respectively
        """

        def failing_execute(_input: object, _ctx: ToolContext) -> JsonValue:
            raise TypeError("disk full")

        def slow_execute(_input: object, _ctx: ToolContext) -> ToolError:
            return ToolError(code="tool_timeout", message="too slow")

        def guarded_execute(_input: object, _ctx: ToolContext) -> JsonValue:
            return "never"

        failing: Tool[object] = Tool(
            name="failing",
            description="A tool.",
            input_schema={"type": "object"},
            effect="read",
            execute=failing_execute,
        )
        slow: Tool[object] = Tool(
            name="slow",
            description="A tool.",
            input_schema={"type": "object"},
            effect="read",
            execute=slow_execute,
        )
        guarded: Tool[object] = Tool(
            name="guarded",
            description="A tool.",
            input_schema={"type": "object"},
            effect="read",
            execute=guarded_execute,
        )
        model = ScriptedModel(
            [
                tool_turn(
                    [
                        ("c1", "failing", "{}"),
                        ("c2", "slow", "{}"),
                        ("c3", "missing", "{}"),
                        ("c4", "guarded", "{}"),
                    ]
                ),
                text_turn(["Sorry."]),
            ]
        )

        def before_tool(_ctx: StepContext, call: ToolCall) -> Decision:
            return Deny(reason="not today") if call.name == "guarded" else Proceed()

        agent = define_agent(
            name="a",
            model=model,
            tools=[failing, slow, guarded],
            middleware=[Middleware(before_tool=before_tool)],
            budget=Budget(max_steps=2),
            clock=FixedClock(),
            ids=SequentialIds(),
        )

        run = agent.run("Try")
        events = await collect(run)

        def coded(code: str, message: str) -> JsonValue:
            return {"code": code, "message": message}

        expected = [
            ToolResult(
                call_id="c1",
                name="failing",
                kind="error",
                output=coded("tool_failed", "TypeError: disk full"),
            ),
            ToolResult(
                call_id="c2", name="slow", kind="error", output=coded("tool_timeout", "too slow")
            ),
            ToolResult(
                call_id="c3",
                name="missing",
                kind="error",
                output=coded("unknown_tool", "Unknown tool: missing"),
            ),
            ToolResult(
                call_id="c4", name="guarded", kind="denied", output=coded("denied", "not today")
            ),
        ]
        self.assertEqual(results(events), expected)
        self.assertEqual(model.requests[1].messages[-1], ToolMessage(content=tuple(expected)))
        result = await run.result
        self.assertEqual((result.stop_reason, result.output), ("end", "Sorry."))
