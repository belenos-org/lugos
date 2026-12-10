# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/usage/answer-a-remote-agent-question.test.ts
"""Answer a remote agent's question.

Task: let a person answer the remote agent's question, maybe in another process.
Guide: docs/guides/a2a.md, "The steps" (steps 5 and 6). A remote task in `INPUT_REQUIRED`
interrupts the run with an elicitation: the agent's question and a one-field form `{ reply }`.
The state is JSON: store it, connect again later, and resume with the person's reply, which goes
to the same remote task. The remote agent here is a transport answering in process.
"""

import json
import re
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, replace

from lugos.a2a import A2aConnection, connect_a2a
from lugos.core import (
    AbortSignal,
    Agent,
    ApprovalAnswer,
    Approved,
    Budget,
    Denied,
    Elicitation,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    RunResult,
    SerializedRunState,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolResult,
    ToolResultReported,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

CARD: dict[str, JsonValue] = {
    "name": "booking",
    "supportedInterfaces": [
        {"url": "http://booking.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"},
    ],
}


async def body(data: bytes) -> AsyncIterator[bytes]:
    """Stream `data` in one chunk."""
    yield data


def respond(value: JsonValue) -> HttpResponse:
    """Return a 200 JSON response."""
    return HttpResponse(
        status=200,
        headers={"content-type": "application/json"},
        body=body(json.dumps(value).encode()),
    )


class BookingAgent:
    """A remote booking agent: it asks each of `questions` in turn on the same task.

    Then it completes the task with the replies it got. A question None is an ask without text.
    """

    def __init__(self, questions: Sequence[str | None]) -> None:
        """Ask `questions`; nothing sent yet."""
        self.questions = questions
        self.sent: list[dict[str, JsonValue]] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Serve the card on a GET; answer a SendMessage with the task."""
        del signal
        if request.method == "GET":
            return respond(CARD)
        envelope = json.loads(request.body)
        self.sent.append(envelope["params"]["message"])
        replies = ",".join(
            "".join(str(part.get("text", "")) for part in parts_of(message))
            for message in self.sent[1:]
        )
        asking = len(self.sent) <= len(self.questions)
        status: dict[str, JsonValue] = {"state": "TASK_STATE_COMPLETED"}
        if asking:
            status = {"state": "TASK_STATE_INPUT_REQUIRED"}
            question = self.questions[len(self.sent) - 1]
            if question is not None:
                status["message"] = {
                    "messageId": "q",
                    "role": "ROLE_AGENT",
                    "parts": [{"text": question}],
                }
        artifacts: list[JsonValue] = (
            [] if asking else [{"artifactId": "b", "parts": [{"text": f"Booked: {replies}."}]}]
        )
        task: dict[str, JsonValue] = {
            "id": "task-1",
            "contextId": "context-1",
            "status": status,
            "artifacts": artifacts,
        }
        return respond({"jsonrpc": "2.0", "id": envelope["id"], "result": {"task": task}})


def parts_of(message: dict[str, JsonValue]) -> list[dict[str, JsonValue]]:
    """Return the parts of a sent message."""
    parts = message.get("parts")
    return [part for part in parts if isinstance(part, dict)] if isinstance(parts, list) else []


def assistant(tool: Tool[JsonValue]) -> Agent:
    """Return the assistant of one process: its model calls the tool."""
    return define_agent(
        name="assistant",
        model=fake_model(
            [
                [
                    ToolCall(call_id="c1", name="booking", input='{"message":"Book a room."}'),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ]
            ]
        ),
        tools=[tool],
        budget=Budget(max_steps=4),
    )


def resumer(tool: Tool[JsonValue]) -> Agent:
    """Return a later process: it reads the tool's result and ends."""
    return define_agent(
        name="assistant",
        model=fake_model(
            [
                [
                    TextDeltaPart(delta="Booked."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ]
            ]
        ),
        tools=[tool],
        budget=Budget(max_steps=4),
    )


def stored(state: SerializedRunState | None) -> SerializedRunState:
    """Return the state as another process reads it back from storage."""
    if state is None:
        raise AssertionError("the run did not interrupt")
    return run_state_from_json(json.loads(json.dumps(run_state_to_json(state))))


@dataclass(frozen=True, slots=True, kw_only=True)
class Resumed:
    """A resumed run: the tool results it reported, and how it ended."""

    results: list[ToolResult]
    result: RunResult


async def resume(agent: Agent, state: SerializedRunState, answer: ApprovalAnswer) -> Resumed:
    """Resume `state` with `answer` for its one request."""
    run = agent.run(resume=state, approvals={state.approvals[0].request_id: answer})
    results = [event.result async for event in run if isinstance(event, ToolResultReported)]
    return Resumed(results=results, result=await run.result)


class AnswerARemoteAgentQuestionTest(OfflineAsyncTestCase):
    """answer a remote agent’s question."""  # noqa: RUF002 (the reference's apostrophe)

    async def test_resume_with_the_reply(self) -> None:
        """given a remote task that asks which city, then asks again without text, when each
        interrupted run is stored and resumed in another process with the person’s reply,
        then each reply goes to the same task and the model gets the completed booking; with
        maxRounds: 1 the second ask ends the tool call tool_failed
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        remote = BookingAgent(["Which city?", None])

        # max_rounds bounds how many times one tool call may ask: here, twice.
        async def connect() -> A2aConnection:
            return await connect_a2a(url="http://booking.test", transport=remote, max_rounds=2)

        asked = await assistant((await connect()).tool).run("Book me a room.").result
        self.assertEqual(asked.stop_reason, "interrupted")
        state = stored(asked.state)
        question = state.approvals[0]
        # Show the question next to the tool call's name: the text is the remote agent's own.
        self.assertEqual(question.call.name if question.call is not None else None, "booking")
        self.assertEqual(
            question.elicitation,
            Elicitation(
                message="Which city?",
                requested_schema={
                    "type": "object",
                    "properties": {"reply": {"type": "string", "title": "Reply"}},
                    "required": ["reply"],
                },
            ),
        )

        # Later, maybe in another process: connect again and resume with the person's reply.
        questions: list[str | None] = []
        outputs: list[JsonValue] = []
        for reply in ("Lyon", "Saturday"):
            pending = state.approvals[0]
            questions.append(pending.elicitation.message if pending.elicitation else None)
            resumed = await resume(
                resumer((await connect()).tool), state, Approved(content={"reply": reply})
            )
            outputs.extend(result.output for result in resumed.results)
            if resumed.result.stop_reason == "interrupted":
                state = stored(resumed.result.state)
            else:
                self.assertEqual(resumed.result.stop_reason, "end")
        # An ask without text is shown in the tool's name.
        self.assertEqual(questions, ["Which city?", "The remote agent booking needs more input."])
        self.assertEqual(
            outputs,
            [{"text": "Booked: Lyon,Saturday.", "taskId": "task-1", "contextId": "context-1"}],
        )

        first, *replies = remote.sent
        self.assertNotIn("taskId", first)
        self.assertEqual(
            [(sent.get("taskId"), sent.get("contextId"), sent.get("parts")) for sent in replies],
            [
                ("task-1", "context-1", [{"text": "Lyon"}]),
                ("task-1", "context-1", [{"text": "Saturday"}]),
            ],
        )
        # Same tool call, next round: the messageId ends with the round, 0, then 1, then 2.
        key = str(first.get("messageId"))
        self.assertRegex(key, r":0$")
        self.assertEqual(
            [sent.get("messageId") for sent in remote.sent],
            [key, re.sub(r":0$", ":1", key), re.sub(r":0$", ":2", key)],
        )

        # With max_rounds=1, the second ask is a tool_failed value for the model, not a question.
        strict = BookingAgent(["Which city?", "Which day?"])

        async def once() -> A2aConnection:
            return await connect_a2a(url="http://booking.test", transport=strict, max_rounds=1)

        first_ask = await assistant((await once()).tool).run("Book me a room.").result
        self.assertEqual(first_ask.stop_reason, "interrupted")
        capped = await resume(
            resumer((await once()).tool),
            stored(first_ask.state),
            Approved(content={"reply": "Lyon"}),
        )
        self.assertEqual(capped.result.stop_reason, "end")
        self.assertEqual([code_of(result) for result in capped.results], ["tool_failed"])
        # The model is told why: the remote agent asked more than max_rounds times.
        self.assertIn("more than 1 time", json.dumps([r.output for r in capped.results]))

    async def test_deny_or_alter(self) -> None:
        """given a question, when the person denies it, answers with more than a reply, or
        the stored state was altered, then the tool call ends denied, input_invalid or
        tool_failed and nothing more is sent
        """
        remote = BookingAgent(["Which city?"])

        async def connect() -> A2aConnection:
            return await connect_a2a(url="http://booking.test", transport=remote)

        asked = await assistant((await connect()).tool).run("Book me a room.").result
        state = stored(asked.state)

        async def results(start: SerializedRunState, answer: ApprovalAnswer) -> list[ToolResult]:
            resumed = await resume(resumer((await connect()).tool), start, answer)
            self.assertEqual(resumed.result.stop_reason, "end")
            return resumed.results

        # Denied: the model is told, and the remote task is not (it waits until it expires).
        denied = await results(state, Denied(reason="Not now."))
        self.assertEqual([result.kind for result in denied], ["denied"])
        # The answer must hold only a string reply.
        extra = await results(state, Approved(content={"reply": "Lyon", "city": "Lyon"}))
        self.assertEqual([(r.kind, code_of(r)) for r in extra], [("error", "input_invalid")])
        # A state edited outside lugos: its stored round is not one lugos wrote.
        altered = replace(
            state,
            approvals=tuple(
                replace(request, carry={"taskId": "task-1", "contextId": "context-1", "round": 1.5})
                for request in state.approvals
            ),
        )
        edited = await results(altered, Approved(content={"reply": "Lyon"}))
        self.assertEqual([(r.kind, code_of(r)) for r in edited], [("error", "tool_failed")])
        self.assertEqual(len(remote.sent), 1)


def code_of(result: ToolResult) -> JsonValue:
    """Return the error code of a tool result, or None."""
    return result.output.get("code") if isinstance(result.output, dict) else None
