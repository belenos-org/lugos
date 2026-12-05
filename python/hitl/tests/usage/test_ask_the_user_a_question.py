# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/usage/ask-the-user-a-question.test.ts
"""Ask the user a question.

Task: let the model ask the user a question through a form, as MCP's elicitation does, and give the
model the answer. This file shows who may answer, the answers the desk refuses, a declined or
cancelled question, and a question asked next to a tool call that needs approval.
"""

import json
from dataclasses import dataclass

from lugos.core import (
    Agent,
    AgentEvent,
    ApprovalAnswer,
    Approved,
    Budget,
    Denied,
    Elicitation,
    FinishPart,
    FinishReason,
    Interrupted,
    JsonValue,
    LugosConfigError,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResultReported,
    define_agent,
)
from lugos.hitl import (
    AnswerInput,
    AnswerOutcome,
    RecordOptions,
    ResumeReady,
    ask_tool,
    create_approvals,
    memory_approval_store,
)
from lugos.testing import FakeModel, OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

DAY = 86_400_000

QUESTION = Elicitation(
    message="Which edition?",
    requested_schema={
        "type": "object",
        "properties": {"edition": {"type": "integer", "minimum": 1}, "note": {"type": "string"}},
        "required": ["edition"],
    },
)
"""The form the model sends: which edition, and an optional note."""


def publish_tool(ran: list[str]) -> Tool[JsonValue]:
    """Return a tool that publishes, and waits for an editor's approval."""

    def execute(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
        ran.append("publish")
        return "published"

    return Tool(
        name="publish",
        description="Publishes the review.",
        input_schema={"type": "object"},
        effect="external",
        needs_approval=True,
        execute=execute,
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class AskAndPublish:
    """A run whose model asks the question and calls `publish` in the same step."""

    agent: Agent
    model: FakeModel
    events: list[AgentEvent]
    ran: list[str]
    ask: str
    publish: str
    run_id: str


async def ask_and_publish(prefix: str) -> AskAndPublish:
    """Return a run whose model asks the question and calls `publish`, then answers."""
    ran: list[str] = []
    question = json.dumps(
        {"message": QUESTION.message, "requestedSchema": QUESTION.requested_schema}
    )
    model = fake_model(
        [
            [
                ToolCall(call_id="call-1", name="ask", input=question),
                ToolCall(call_id="call-2", name="publish", input="{}"),
                FinishPart(finish_reason=FinishReason(unified="tool-calls")),
            ],
            [
                TextDeltaPart(delta="Published the second edition."),
                FinishPart(finish_reason=FinishReason(unified="stop")),
            ],
        ]
    )
    agent = define_agent(
        name="reviewer",
        model=model,
        tools=[ask_tool(), publish_tool(ran)],
        budget=Budget(max_steps=4),
        ids=sequential_ids(prefix),
    )
    events = [event async for event in agent.run("Publish the review.")]

    def id_of(tool: str) -> str:
        return next(
            event.request.request_id
            for event in events
            if isinstance(event, Interrupted)
            and event.request.call is not None
            and event.request.call.name == tool
        )

    return AskAndPublish(
        agent=agent,
        model=model,
        events=events,
        ran=ran,
        ask=id_of("ask"),
        publish=id_of("publish"),
        run_id=f"{prefix}1",
    )


def ask_output_seen_by(model: FakeModel) -> JsonValue:
    """Return the output of the `ask` tool call that the model receives in its next request."""
    messages = model.requests[-1].messages
    parts = [
        part for message in messages if isinstance(message, ToolMessage) for part in message.content
    ]
    return next(part.output for part in parts if part.name == "ask")


def answer(actor: str, given: ApprovalAnswer) -> AnswerInput:
    """Return the answer of `actor`."""
    return AnswerInput(actor=actor, answer=given)


class AskTheUserAQuestionTest(OfflineAsyncTestCase):
    """Ask the user a question."""

    async def test_question_next_to_an_approval(self) -> None:
        """FR-ASK4: given a question for alice next to an approval, when it is recorded, answered
        and resumed, then it goes to alice alone (no asker throws), the answer is accepted, repeats
        or conflicts and reaches the model, bad or no content is invalid, a decline is denied, bob
        forbidden, refusals pending
        """
        store = memory_approval_store()
        desk = create_approvals(store=store, clock=fixed_clock(1_000))
        recording = RecordOptions(assignees=["editor"], ttl_ms=DAY, asker="alice")

        # Recording: a question belongs to the user it asks, whatever `assignees` says.
        first = await ask_and_publish("a-")
        elsewhere = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
        with self.assertRaises(LugosConfigError):
            await elsewhere.record(first.events, RecordOptions(assignees=["editor"], ttl_ms=DAY))
        await desk.record(first.events, recording)
        asked = await desk.get(first.ask)
        assert asked is not None
        self.assertEqual(
            (asked.elicitation, asked.assignees, asked.status), (QUESTION, ("alice",), "pending")
        )
        approval = await desk.get(first.publish)
        assert approval is not None
        self.assertEqual((approval.assignees, approval.status), (("editor",), "pending"))
        self.assertIsNone(approval.elicitation)
        self.assertEqual([record.request_id for record in await desk.queue("alice")], [first.ask])

        # Answering: the content must fit the form; the same answer twice is one answer.
        content: JsonValue = {"edition": 2, "note": "ok"}
        accepted = await desk.answer(first.ask, answer("alice", Approved(content=content)))
        record = accepted.record
        assert record is not None
        self.assertEqual(
            (accepted.kind, record.status, record.content, record.action, record.answered_by),
            ("ok", "approved", content, "accept", "alice"),
        )
        again = await desk.answer(
            first.ask, answer("alice", Approved(content={"edition": 2, "note": "ok"}))
        )
        self.assertEqual(again, accepted)
        other = await desk.answer(first.ask, answer("alice", Approved(content={"edition": 3})))
        self.assertEqual(other, AnswerOutcome(kind="conflict", record=record))

        # Resuming: the model receives MCP's result, and the approved tool runs.
        await desk.answer(first.publish, answer("editor", Approved()))
        ready = await desk.resume_options(first.run_id)
        assert isinstance(ready, ResumeReady), ready
        result = await first.agent.run(resume=ready.resume, approvals=ready.approvals).result
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(first.ran, ["publish"])
        self.assertEqual(ask_output_seen_by(first.model), {"action": "accept", "content": content})

        # Invalid answers write nothing.
        second = await ask_and_publish("b-")
        await desk.record(second.events, recording)
        wrong_type = answer("alice", Approved(content={"edition": "two"}))
        self.assertEqual(await desk.answer(second.ask, wrong_type), AnswerOutcome(kind="invalid"))
        self.assertEqual(
            await desk.answer(second.ask, answer("alice", Approved())),
            AnswerOutcome(kind="invalid"),
        )
        unchanged = await desk.get(second.ask)
        assert unchanged is not None
        self.assertEqual((unchanged.status, unchanged.version), ("pending", 0))

        # Declining is a denial with MCP's action.
        third = await ask_and_publish("c-")
        await desk.record(third.events, recording)
        await desk.answer(third.ask, answer("alice", Denied(action="decline")))
        declined = await desk.get(third.ask)
        assert declined is not None
        self.assertEqual(
            (declined.status, declined.action, declined.reason), ("denied", "decline", "declined")
        )

        # Only the asker may answer; anyone else is forbidden and writes nothing.
        fourth = await ask_and_publish("d-")
        await desk.record(fourth.events, recording)
        forbidden = await desk.answer(fourth.ask, answer("bob", Approved(content={"edition": 1})))
        self.assertEqual(forbidden, AnswerOutcome(kind="forbidden"))
        untouched = await desk.get(fourth.ask)
        assert untouched is not None
        self.assertEqual((untouched.status, untouched.version), ("pending", 0))

    async def test_cancelled_or_denied_question(self) -> None:
        """given a question cancelled by the user, and another denied with a reason, when each run
        resumes, then the ask tool call is denied with reason cancelled and action cancel, or with
        the reason given
        """
        cases: list[tuple[Denied, Denied, str]] = [
            (Denied(action="cancel"), Denied(reason="cancelled", action="cancel"), "cancelled"),
            (Denied(reason="Not now."), Denied(reason="Not now."), "Not now."),
        ]
        for given, expected, message in cases:
            desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
            run = await ask_and_publish("e-")
            recording = RecordOptions(assignees=["editor"], ttl_ms=DAY, asker="alice")
            await desk.record(run.events, recording)
            await desk.answer(run.ask, answer("alice", given))
            await desk.answer(run.publish, answer("editor", Denied()))
            ready = await desk.resume_options(run.run_id)
            assert isinstance(ready, ResumeReady)
            self.assertEqual(ready.approvals[run.ask], expected)
            resumed = [
                event
                async for event in run.agent.run(resume=ready.resume, approvals=ready.approvals)
            ]
            results = [event.result for event in resumed if isinstance(event, ToolResultReported)]
            asked = next(result for result in results if result.name == "ask")
            self.assertEqual(
                (asked.kind, asked.output), ("denied", {"code": "denied", "message": message})
            )

    async def test_answers_that_do_not_fit(self) -> None:
        """given answers that do not fit their request, when they are written, then content or an
        action on a tool approval, and an edited input on a question, are invalid
        """
        desk = create_approvals(store=memory_approval_store(), clock=fixed_clock(1_000))
        run = await ask_and_publish("f-")
        await desk.record(
            run.events, RecordOptions(assignees=["editor"], ttl_ms=DAY, asker="alice")
        )
        misfits = [
            (run.publish, answer("editor", Approved(content={"edition": 1}))),
            (run.publish, answer("editor", Denied(action="cancel"))),
            (run.ask, answer("alice", Approved(input={}, content={"edition": 1}))),
        ]
        for request_id, given in misfits:
            self.assertEqual(await desk.answer(request_id, given), AnswerOutcome(kind="invalid"))

    async def test_resume_without_the_desk(self) -> None:
        """given an application that resumes without the desk, when the ask tool call resumes with
        content its form refuses, then the tool checks it again and the model receives an
        input_invalid result
        """
        run = await ask_and_publish("g-")
        paused = next(event for event in run.events if isinstance(event, Interrupted))
        result = await run.agent.run(
            resume=paused.state,
            approvals={run.ask: Approved(content={"edition": 0}), run.publish: Denied()},
        ).result
        self.assertEqual(result.stop_reason, "end")
        output = ask_output_seen_by(run.model)
        assert isinstance(output, dict)
        self.assertEqual(output.get("code"), "input_invalid")

    def test_ask_tool_options(self) -> None:
        """given askTool with its own name and description, when an agent offers it, then the model
        sees that name, the tool only reads, and the default description warns against asking for
        secrets
        """
        clarify = ask_tool(name="clarify", description="Ask the reader.")
        self.assertEqual(
            (clarify.name, clarify.description, clarify.effect),
            ("clarify", "Ask the reader.", "read"),
        )
        self.assertEqual(ask_tool().name, "ask")
        self.assertRegex(ask_tool().description, "passwords, API keys, access tokens or payment")
