# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/acceptance/rounds.test.ts
"""`INPUT_REQUIRED` is a returned ask (ADR 0011, section 9): FR-A2A6 to FR-A2A8.

Against the in-process server, each resume going through JSON as a restarted process reads its
state.
"""

import json
from collections.abc import Sequence
from dataclasses import replace

from lugos.a2a import connect_a2a
from lugos.core import (
    Denied,
    Elicitation,
    JsonSchema,
    JsonValue,
    SerializedRunState,
    Tool,
    ToolResult,
    Valid,
    approval_request_to_json,
)
from lugos.hitl import parse_elicitation
from lugos.testing import OfflineAsyncTestCase

from ..support.executor import QUESTIONS, TckExecutor
from ..support.runs import (
    Scripted,
    call_turn,
    keyed,
    resume_approved,
    scripted_agent,
    text_turn,
    through_json,
    tool_results_in,
)
from ..support.server import AGENT_URL, a2a_server, agent_card
from ..support.transport import TestTransport

FORM: JsonSchema = {
    "type": "object",
    "properties": {"reply": {"type": "string", "title": "Reply"}},
    "required": ["reply"],
}
"""ADR 0011, section 9's form."""


class Remote:
    """A server, its test transport, and a fresh connection to it for each process."""

    def __init__(self, question: Sequence[JsonValue] | None = None) -> None:
        """Start the server."""
        self.server = TckExecutor(question)
        self.wire = TestTransport(a2a_server(agent_card(), self.server))
        self.keys: list[str] = []

    async def connect(self, max_rounds: int = 10) -> Tool[JsonValue]:
        """Return a new connection's tool, recording each call's idempotency key."""
        connection = await connect_a2a(
            url=AGENT_URL, transport=self.wire, name="weather", max_rounds=max_rounds
        )
        return keyed(connection.tool, self.keys)


class Interrupted:
    """A first run that interrupted: its agent and model, and its state."""

    def __init__(self, scripted: Scripted, state: SerializedRunState) -> None:
        """Keep the run."""
        self.scripted = scripted
        self.state = state


def with_carry(state: SerializedRunState, carry: JsonValue) -> SerializedRunState:
    """Return `state` with its requests' carry replaced."""
    return replace(state, approvals=tuple(replace(r, carry=carry) for r in state.approvals))


def carry_of(state: SerializedRunState | None) -> JsonValue:
    """Return the JSON form of the carry of `state`'s first request."""
    if state is None or not state.approvals:
        return None
    return approval_request_to_json(state.approvals[0]).get("carry")


class RoundsTest(OfflineAsyncTestCase):
    """INPUT_REQUIRED is a returned ask, resumed in another process."""

    async def interrupted(self, tool: Tool[JsonValue], message: str) -> Interrupted:
        """Run a model that calls `tool` with `message`; the run must interrupt."""
        scripted = scripted_agent([tool], [call_turn("weather", message), text_turn("Done.")])
        result = await scripted.agent.run("Ask the remote agent.").result
        self.assertEqual(result.stop_reason, "interrupted")
        if result.state is None:
            self.fail("the run did not interrupt")
        return Interrupted(scripted, result.state)

    async def resumed_in(
        self, tool: Tool[JsonValue], state: SerializedRunState, content: JsonValue
    ) -> list[ToolResult]:
        """Resume `state` in a new process whose model ends the run; the tool results."""
        scripted = scripted_agent([tool], [text_turn("Done.")])
        await resume_approved(scripted.agent, state, content)
        return tool_results_in(scripted.model.requests, 0)

    def error_of(self, results: list[ToolResult]) -> JsonValue:
        """Return the error output of the one tool result."""
        self.assertEqual(len(results), 1)
        return results[0].output if results[0].kind == "error" else {"kind": results[0].kind}

    async def test_asks(self) -> None:
        """FR-A2A6: given the server’s executor answering tck-input-required with
        TASK_STATE_INPUT_REQUIRED and the status message Which city?, and another answering
        it with a status message holding only a data part, when a run calls the tool, then
        the run ends interrupted with one request holding elicitation { message: Which
        city?, requestedSchema } with ADR 0011, section 9’s form, and carry { taskId,
        contextId, round: 1 } with the server’s ids; the form passes @lugos/hitl’s
        parseElicitation; no tool result reached the model; the second gives the message The
        remote agent weather needs more input.
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        asking = Remote()
        run = await self.interrupted(await asking.connect(), "tck-input-required weather")
        [seen] = asking.server.seen
        self.assertEqual(len(run.state.approvals), 1)
        [request] = run.state.approvals
        self.assertEqual(
            request.elicitation, Elicitation(message="Which city?", requested_schema=FORM)
        )
        self.assertEqual(
            carry_of(run.state),
            {"taskId": seen.task_id, "contextId": seen.context_id, "round": 1},
        )
        asked: JsonValue = {"message": "Which city?", "requestedSchema": FORM}
        self.assertEqual(parse_elicitation(asked), Valid(value=request.elicitation))
        self.assertEqual(len(run.scripted.model.requests), 1)
        self.assertEqual(tool_results_in(run.scripted.model.requests, 0), [])

        data_only = Remote([{"data": {"field": "city"}}])
        second = await self.interrupted(await data_only.connect(), "tck-input-required weather")
        elicitation = second.state.approvals[0].elicitation
        self.assertEqual(
            elicitation.message if elicitation is not None else None,
            "The remote agent weather needs more input.",
        )

    async def test_resumes(self) -> None:
        """FR-A2A7: given the interrupt of FR-A2A6, when its state goes through JSON, a new
        connectA2a and a new agent are built, and the run is resumed approved with content:
        { reply: Paris }, then one new SendMessage is sent, with the task’s taskId and
        contextId, role ROLE_USER, one part { text: Paris } and messageId
        <idempotencyKey>:1; the executor saw it on the same task; the task completes, the
        model’s next request holds the value, and the run ends end
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        asking = Remote()
        run = await self.interrupted(await asking.connect(), "tck-input-required weather")
        restored = through_json(run.state)
        scripted = scripted_agent([await asking.connect()], [text_turn("Done.")])
        result = await resume_approved(scripted.agent, restored, {"reply": "Paris"})

        first, second = asking.server.seen
        key, again = asking.keys
        self.assertEqual(again, key)
        messages = asking.wire.messages()
        self.assertEqual(len(messages), 2)
        self.assertEqual(
            messages[1],
            {
                "messageId": f"{key}:1",
                "taskId": first.task_id,
                "contextId": first.context_id,
                "role": "ROLE_USER",
                "parts": [{"text": "Paris"}],
            },
        )
        self.assertEqual(
            (second.follow_up, second.task_id, second.text), (True, first.task_id, "Paris")
        )
        output: JsonValue = {
            "text": "It is sunny in Paris.",
            "taskId": first.task_id,
            "contextId": first.context_id,
        }
        self.assertEqual(
            tool_results_in(scripted.model.requests, 0),
            [ToolResult(call_id="call-1", name="weather", kind="value", output=output)],
        )
        self.assertEqual(result.stop_reason, "end")

    async def test_multi_turn_and_refusals(self) -> None:
        """FR-A2A8: given tck-multi-turn (ACTS CORE-MULTI-001: two asks, then completion);
        the same with maxRounds: 1; the interrupt of FR-A2A6 resumed denied with a reason;
        the same resumed approved with contents { reply: 3 }, {}, { reply: x, other: 1 } and
        Paris, written to the state without the desk; the same resumed approved with {
        reply: Paris } after its request’s carry was replaced in the state by { taskId: 1,
        contextId: c, round: 1 }, { taskId: t, round: 1 } and { taskId: t, contextId: c,
        round: 0.5 }, when the runs resume each time they interrupt, then multi-turn
        completes after two resumes, with messageIds <key>:0, <key>:1 and <key>:2 on the
        same task and round 1 then 2 in the carries; with maxRounds: 1 the second ask ends
        the tool call tool_failed with no interrupt; the denial reaches the model as denied
        and no request is sent; each invalid content ends the tool call input_invalid and
        each malformed carry ends it tool_failed, and no request is sent
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        # CORE-MULTI-001: two asks, two resumes, one task.
        multi = Remote()
        turn = await self.interrupted(await multi.connect(), "tck-multi-turn weather")
        asked: list[str] = []
        rounds: list[JsonValue] = []
        state: SerializedRunState | None = turn.state
        last = turn.scripted
        for reply in ("Paris", "Monday"):
            if state is None:
                self.fail("no state")
            elicitation = state.approvals[0].elicitation
            asked.append(elicitation.message if elicitation is not None else "")
            carry = carry_of(state)
            rounds.append(carry.get("round") if isinstance(carry, dict) else None)
            script = [] if reply == "Paris" else [text_turn("Done.")]
            nxt = scripted_agent([await multi.connect()], script)
            result = await resume_approved(nxt.agent, state, {"reply": reply})
            state = result.state
            last = nxt
            self.assertEqual(result.stop_reason, "end" if reply == "Monday" else "interrupted")
        self.assertEqual(asked, list(QUESTIONS))
        self.assertEqual(rounds, [1, 2])
        key = multi.keys[0]
        self.assertEqual(
            [message.get("messageId") for message in multi.wire.messages()],
            [f"{key}:0", f"{key}:1", f"{key}:2"],
        )
        self.assertEqual(len({seen.task_id for seen in multi.server.seen}), 1)
        [done] = tool_results_in(last.model.requests, 0)
        self.assertEqual(done.kind, "value")
        self.assertEqual(
            done.output.get("text") if isinstance(done.output, dict) else None,
            "It is sunny in Paris on Monday.",
        )

        # max_rounds=1: the second ask is a tool_failed value, not an interrupt.
        bounded = Remote()
        once = await self.interrupted(await bounded.connect(max_rounds=1), "tck-multi-turn weather")
        capped = scripted_agent([await bounded.connect(max_rounds=1)], [text_turn("Done.")])
        ended = await resume_approved(capped.agent, once.state, {"reply": "Paris"})
        self.assertEqual(ended.stop_reason, "end")
        error = self.error_of(tool_results_in(capped.model.requests, 0))
        self.assertEqual(error.get("code") if isinstance(error, dict) else None, "tool_failed")

        # Denied, invalid answers and malformed carries: nothing is sent.
        quiet = Remote()
        ask = await self.interrupted(await quiet.connect(), "tck-input-required weather")
        sent = len(quiet.wire.messages())
        denying = scripted_agent([await quiet.connect()], [text_turn("Done.")])
        restored = through_json(ask.state)
        denials = {r.request_id: Denied(reason="Not now.") for r in restored.approvals}
        denied = await denying.agent.run(resume=restored, approvals=denials).result
        self.assertEqual(denied.stop_reason, "end")
        self.assertEqual([r.kind for r in tool_results_in(denying.model.requests, 0)], ["denied"])

        contents: list[JsonValue] = [{"reply": 3}, {}, {"reply": "x", "other": 1}, "Paris"]
        for content in contents:
            results = await self.resumed_in(await quiet.connect(), ask.state, content)
            error = self.error_of(results)
            with self.subTest(json.dumps(content)):
                self.assertEqual(
                    error.get("code") if isinstance(error, dict) else None, "input_invalid"
                )
        malformed: list[JsonValue] = [
            {"taskId": 1, "contextId": "c", "round": 1},
            {"taskId": "t", "round": 1},
            {"taskId": "t", "contextId": "c", "round": 0.5},
        ]
        for carry in malformed:
            results = await self.resumed_in(
                await quiet.connect(), with_carry(ask.state, carry), {"reply": "Paris"}
            )
            error = self.error_of(results)
            with self.subTest(json.dumps(carry)):
                self.assertEqual(
                    error.get("code") if isinstance(error, dict) else None, "tool_failed"
                )
        self.assertEqual(len(quiet.wire.messages()), sent)
