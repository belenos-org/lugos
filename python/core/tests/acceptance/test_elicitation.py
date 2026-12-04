# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/elicitation.test.ts
"""Elicitation (ADR 0007, section 4): a tool that asks the user, answered through a resume."""

import json
from collections.abc import Sequence
from dataclasses import dataclass, field

from lugos.core import (
    UNSET,
    Absent,
    Agent,
    AgentEvent,
    ApprovalRequest,
    Approved,
    Budget,
    Denied,
    Deny,
    Elicitation,
    Interrupted,
    JsonValue,
    LugosConfigError,
    Middleware,
    ModelStreamPart,
    SerializedRunState,
    Tool,
    ToolCall,
    ToolContext,
    ToolResult,
    ToolResultReported,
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

REQUESTED_SCHEMA: dict[str, JsonValue] = {
    "type": "object",
    "properties": {"name": {"type": "string"}},
}


def question_of(value: JsonValue) -> str | None:
    """Return the trimmed question of an `ask` input."""
    if isinstance(value, dict):
        question = value.get("question")
        if isinstance(question, str):
            return question.strip()
    return None


@dataclass
class Setup:
    """An agent with an `ask` tool that elicits, a `publish` tool that needs approval and `look`."""

    agent: Agent
    model: ScriptedModel
    answers: list[JsonValue | Absent] = field(default_factory=list[JsonValue | Absent])
    ran: list[str] = field(default_factory=list[str])


def setup(
    turns: Sequence[Sequence[ModelStreamPart]], middleware: Sequence[Middleware] = ()
) -> Setup:
    """Build the asker agent."""
    answers: list[JsonValue | Absent] = []
    ran: list[str] = []

    def ask_execute(_question: str, ctx: ToolContext) -> JsonValue:
        ran.append("ask")
        answers.append(ctx.answer)
        return {"action": "accept", "content": None if ctx.answer is UNSET else ctx.answer}

    ask = Tool[str](
        name="ask",
        description="Asks the user.",
        input_schema={"type": "object", "properties": {"question": {"type": "string"}}},
        validate=schema(question_of, "question must be a string"),
        effect="read",
        elicitation=lambda question: Elicitation(
            message=question, requested_schema=REQUESTED_SCHEMA
        ),
        execute=ask_execute,
    )

    def plain(name: str, needs_approval: bool) -> Tool[object]:
        def execute(_input: object, ctx: ToolContext) -> JsonValue:
            ran.append(name)
            answers.append(ctx.answer)
            return f"{name} done"

        return Tool(
            name=name,
            description=f"The {name} tool.",
            input_schema={"type": "object"},
            effect="external" if name == "publish" else "read",
            needs_approval=needs_approval,
            execute=execute,
        )

    model = ScriptedModel(turns)
    agent = define_agent(
        name="asker",
        model=model,
        tools=[ask, plain("publish", True), plain("look", False)],
        middleware=middleware,
        budget=Budget(max_steps=3),
        clock=FixedClock(),
        ids=SequentialIds(),
    )
    return Setup(agent, model, answers, ran)


ASK_TURN = tool_turn([("c1", "ask", '{"question":"  Whose birthday? "}')])


def results(events: Sequence[AgentEvent]) -> list[ToolResult]:
    """Return the tool results of a run."""
    return [event.result for event in events if isinstance(event, ToolResultReported)]


async def asked_state() -> SerializedRunState:
    """Return the interrupted state of a run whose model calls `ask`, after a JSON round trip."""
    result = await setup([ASK_TURN]).agent.run("Plan the party.").result
    assert result.stop_reason == "interrupted" and result.state is not None
    return run_state_from_json(json.loads(json.dumps(run_state_to_json(result.state))))


class ElicitationTest(OfflineAsyncTestCase):
    """Elicitation."""

    async def test_interrupts(self) -> None:
        """FR-ASK1: given a tool with elicitation and no needsApproval called with a valid input,
        and the same call denied by beforeTool, when they run, then the first ends interrupted
        with one request whose elicitation is the tool's for the validated input, with the tool
        call and its effect, without running execute; the second never interrupts and the model
        receives the denied result
        """
        first = setup([ASK_TURN])
        result = await first.agent.run("Plan the party.").result
        self.assertEqual(result.stop_reason, "interrupted")
        assert result.state is not None
        [request] = result.state.approvals
        self.assertEqual(
            request,
            ApprovalRequest(
                request_id=request.request_id,
                reason=request.reason,
                call=ToolCall(call_id="c1", name="ask", input='{"question":"  Whose birthday? "}'),
                effect="read",
                elicitation=Elicitation(
                    message="Whose birthday?", requested_schema=REQUESTED_SCHEMA
                ),
            ),
        )
        self.assertEqual(first.ran, [])

        deny = Middleware(before_tool=lambda _ctx, _call: Deny(reason="No questions."))
        denied = setup([ASK_TURN, text_turn(["Fine."])], [deny])
        events = await collect(denied.agent.run("Plan the party."))
        self.assertFalse(any(isinstance(event, Interrupted) for event in events))
        self.assertEqual(
            results(events),
            [
                ToolResult(
                    call_id="c1",
                    name="ask",
                    kind="denied",
                    output={"code": "denied", "message": "No questions."},
                )
            ],
        )
        last = json.dumps(message_to_json(denied.model.requests[1].messages[-1]))
        self.assertIn("No questions.", last)
        self.assertEqual(denied.ran, [])

    async def test_answers(self) -> None:
        """FR-ASK2: given the interrupted elicitation, a run interrupted by a tool approval and a
        tool without elicitation whose input holds an answer key, when they resume with content,
        input, no content, decline, or content and cancel on the approval, and the last tool is
        called, then content reaches ctx.answer once and the tool value goes to the model, the
        misfit answers throw LugosConfigError, the decline gives a denied result without running
        the tool, and the last tool sees no answer
        """
        state = await asked_state()
        request_id = state.approvals[0].request_id

        def fresh() -> Setup:
            return setup([ASK_TURN, text_turn(["Thanks."])])

        content: JsonValue = {"name": "Ada"}
        accepted = fresh()
        events = await collect(
            accepted.agent.run(resume=state, approvals={request_id: Approved(content=content)})
        )
        self.assertEqual(accepted.ran, ["ask"])
        self.assertEqual(accepted.answers, [content])
        self.assertEqual(
            results(events),
            [
                ToolResult(
                    call_id="c1",
                    name="ask",
                    kind="value",
                    output={"action": "accept", "content": content},
                )
            ],
        )
        self.assertIn('"Ada"', json.dumps(message_to_json(accepted.model.requests[0].messages[-1])))

        for misfit_answer in (Approved(input={"question": "Other?"}), Approved()):
            with self.subTest(answer=misfit_answer):
                misfit = fresh()
                with self.assertRaises(LugosConfigError):
                    misfit.agent.run(resume=state, approvals={request_id: misfit_answer})
                self.assertEqual(misfit.ran, [])

        declined = fresh()
        declined_events = await collect(
            declined.agent.run(resume=state, approvals={request_id: Denied(action="decline")})
        )
        [denied_result] = results(declined_events)
        self.assertEqual(denied_result.kind, "denied")
        assert isinstance(denied_result.output, dict)
        self.assertEqual(denied_result.output["code"], "denied")
        self.assertEqual(declined.ran, [])

        publishing = setup([tool_turn([("p1", "publish", "{}")])])
        paused = await publishing.agent.run("Publish.").result
        assert paused.state is not None
        saved = paused.state
        publish_id = saved.approvals[0].request_id
        for answer in (Approved(content=content), Denied(action="cancel")):
            with self.subTest(answer=answer), self.assertRaises(LugosConfigError):
                publishing.agent.run(resume=saved, approvals={publish_id: answer})

        looking = setup(
            [tool_turn([("l1", "look", '{"answer":{"name":"Mallory"}}')]), text_turn(["Seen."])]
        )
        await looking.agent.run("Look.").result
        self.assertEqual(looking.ran, ["look"])
        self.assertEqual(looking.answers, [UNSET])
