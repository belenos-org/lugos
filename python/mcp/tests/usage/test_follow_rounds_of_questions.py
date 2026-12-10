# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/follow-rounds-of-questions.test.ts
"""Task: follow a server that asks several questions, or asks again, during one tool call, and
bound how many rounds it may take with `max_rounds`.

The README's server-questions section states the rules; test_answer_a_server_question.py shows one
question answered. Each `input_required` result counts as one round; the requests lugos does not
answer end the tool call as a value.
"""

from collections.abc import Callable
from dataclasses import dataclass

from lugos.core import (
    Approved,
    Budget,
    HttpResponse,
    JsonValue,
    ToolResultReported,
    define_agent,
)
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.runs import call_turn, text_turn
from ..support.server import (
    YES_NO,
    Handler,
    McpServer,
    Recorded,
    Retry,
    form,
    input_required,
    json_response,
    text_result,
    tool,
)

REGION: JsonValue = {
    "type": "object",
    "properties": {"region": {"type": "string", "enum": ["eu", "us"]}},
    "required": ["region"],
}
"""A form with another question: MCP's string enum primitive."""

ACCEPTED: JsonValue = {"action": "accept", "content": {"ok": True}}


@dataclass(frozen=True, slots=True)
class Answered:
    """The questions asked, what the model received and what every tools/call carried."""

    asked: list[str]
    outputs: list[JsonValue]
    retries: list[tuple[JsonValue, JsonValue]]


def ok(_message: str) -> JsonValue:
    """Return the default answer to any question."""
    return {"ok": True}


async def deploy_answering_all(
    server: McpServer, *, max_rounds: int = 10, answer: Callable[[str], JsonValue] = ok
) -> Answered:
    """Run an agent that calls `deploy` once, resuming it approved each time it interrupts.

    As an operator answering every question would: `answer` gives the content for a question's
    message. Returns the questions asked, what the model received and every tools/call sent.
    """
    connection = await connect_mcp(
        url="http://deployer.test/mcp", transport=server, max_rounds=max_rounds
    )
    agent = define_agent(
        name="release",
        model=fake_model([call_turn(("deploy", {})), text_turn("Done.")]),
        tools=connection.tools,
        budget=Budget(max_steps=2),
    )
    asked: list[str] = []
    outputs: list[JsonValue] = []
    run = agent.run("Ship it.")
    while True:
        outputs += [
            event.result.output async for event in run if isinstance(event, ToolResultReported)
        ]
        result = await run.result
        if str(result.stop_reason) != "interrupted" or result.state is None:
            assert str(result.stop_reason) == "end"
            break
        messages = [
            request.elicitation.message if request.elicitation else ""
            for request in result.state.approvals
        ]
        asked += messages
        approvals = {
            request.request_id: Approved(content=answer(message))
            for request, message in zip(result.state.approvals, messages, strict=True)
        }
        run = agent.run(resume=result.state, approvals=approvals)
    await connection.close()
    retries = [
        (recorded.params.get("inputResponses"), recorded.params.get("requestState"))
        for recorded in server.calls("tools/call")
    ]
    return Answered(asked, outputs, retries)


def deploy_server(answer: Handler) -> McpServer:
    """Return a server whose deploy tool answers with `answer`, given what the request carries."""
    return McpServer("deployer", [tool("deploy", "Deploys the release.")], call=answer)


def wire_server(result: dict[str, JsonValue]) -> McpServer:
    """Return a server answering tools/call by hand on the wire with `result`."""

    def answer(recorded: Recorded, _index: int) -> HttpResponse | None:
        if recorded.method != "tools/call":
            return None
        return json_response({"jsonrpc": "2.0", "id": recorded.body["id"], "result": result})

    return McpServer("deployer", [tool("deploy", "Deploys the release.")], wire=answer)


def code_of(output: JsonValue) -> JsonValue:
    """Return the code of an error output."""
    return output.get("code") if isinstance(output, dict) else None


class FollowRoundsOfQuestionsTest(OfflineAsyncTestCase):
    """follow a server’s rounds of questions."""  # noqa: RUF002 (the reference's apostrophe)

    async def test_rounds(self) -> None:
        """FR-MCP7: given servers asking two questions at once, a bare requestState, too many
        rounds, a URL-mode question, a sampling request and a nested form, when runs answer each
        interrupt, then questions come in key order and go back under their keys, the bare state
        is retried, the rest give tool_failed
        """

        # Two questions in one result, listed out of key order, each with its own form: one
        # interrupt each, then one retry with each answer under its own question's key.
        def two_questions(
            _name: str, _args: dict[str, JsonValue], retry: Retry
        ) -> dict[str, JsonValue]:
            if retry.input_responses is None:
                return input_required(
                    {
                        "second": form("Which region?", REGION, True),
                        "first": form("Deploy?", YES_NO, True),
                    }
                )
            return text_result("both answered")

        answers: dict[str, JsonValue] = {"Deploy?": {"ok": True}, "Which region?": {"region": "eu"}}
        two = await deploy_answering_all(
            deploy_server(two_questions), answer=lambda m: answers.get(m)
        )
        self.assertEqual(two.asked, ["Deploy?", "Which region?"])
        self.assertEqual(
            two.retries,
            [
                (None, None),
                (
                    {
                        "first": {"action": "accept", "content": {"ok": True}},
                        "second": {"action": "accept", "content": {"region": "eu"}},
                    },
                    None,
                ),
            ],
        )
        self.assertEqual(two.outputs, [[{"type": "text", "text": "both answered"}]])

        # Each answer is checked against its own question's form: the boolean answer given to
        # the region question ends the tool call with input_invalid, and no retry is sent.
        mixed = await deploy_answering_all(deploy_server(two_questions))
        self.assertEqual(mixed.asked, ["Deploy?", "Which region?"])
        self.assertEqual(len(mixed.retries), 1)
        self.assertEqual([code_of(output) for output in mixed.outputs], ["input_invalid"])

        # A requestState and no question: retried at once with it, without interrupt.
        def bare_state(
            _name: str, _args: dict[str, JsonValue], retry: Retry
        ) -> dict[str, JsonValue]:
            if retry.request_state is None:
                return input_required(None, "step-1")
            return text_result("resumed")

        bare = await deploy_answering_all(deploy_server(bare_state))
        self.assertEqual(bare.asked, [])
        self.assertEqual(bare.retries, [(None, None), (None, "step-1")])
        self.assertEqual(bare.outputs, [[{"type": "text", "text": "resumed"}]])

        # max_rounds 2: two input_required results are accepted, the third ends the tool call.
        def growing(_name: str, _args: dict[str, JsonValue], retry: Retry) -> dict[str, JsonValue]:
            return input_required(None, f"{retry.request_state or ''}+")

        endless = await deploy_answering_all(deploy_server(growing), max_rounds=2)
        self.assertEqual(endless.asked, [])
        self.assertEqual([state for _, state in endless.retries], [None, "+", "++"])
        self.assertEqual([code_of(output) for output in endless.outputs], ["tool_failed"])

        def asking(_name: str, _args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
            return input_required({"again": form("Again?", YES_NO, True)})

        again = await deploy_answering_all(deploy_server(asking), max_rounds=2)
        self.assertEqual(again.asked, ["Again?", "Again?"])
        self.assertEqual(
            again.retries,
            [(None, None), ({"again": ACCEPTED}, None), ({"again": ACCEPTED}, None)],
        )
        self.assertEqual([code_of(output) for output in again.outputs], ["tool_failed"])

        # What lugos does not answer, written by hand on the wire.
        unanswered: dict[str, JsonValue] = {
            "url": {
                "method": "elicitation/create",
                "params": {
                    "mode": "url",
                    "message": "Sign in",
                    "url": "https://example.invalid/login",
                    "elicitationId": "e-1",
                },
            },
            "sampling": {
                "method": "sampling/createMessage",
                "params": {
                    "messages": [
                        {"role": "user", "content": {"type": "text", "text": "Capital of France?"}}
                    ],
                    "maxTokens": 10,
                },
            },
            "nested": {
                "method": "elicitation/create",
                "params": {
                    "message": "Where?",
                    "requestedSchema": {
                        "type": "object",
                        "properties": {
                            "address": {
                                "type": "object",
                                "properties": {"city": {"type": "string"}},
                            }
                        },
                    },
                },
            },
        }
        for name, request in unanswered.items():
            with self.subTest(name):
                refused = await deploy_answering_all(
                    wire_server(input_required({name: request}, "kept"))
                )
                self.assertEqual(refused.asked, [])
                self.assertEqual(len(refused.retries), 1)
                (output,) = refused.outputs
                assert isinstance(output, dict)
                self.assertEqual(code_of(output), "tool_failed")
                self.assertIsInstance(output["message"], str)

    async def test_default_max_rounds(self) -> None:
        """given a server that keeps answering input_required and no maxRounds, when a run calls
        its tool, then lugos sends 10 rounds and the 11th input_required ends the tool call with
        tool_failed
        """
        server = wire_server(input_required(None, "again"))
        connection = await connect_mcp(url="http://deployer.test/mcp", transport=server)
        agent = define_agent(
            name="release",
            model=fake_model([call_turn(("deploy", {})), text_turn("Done.")]),
            tools=connection.tools,
            budget=Budget(max_steps=2),
        )
        outputs = [
            event.result.output
            async for event in agent.run("Ship it.")
            if isinstance(event, ToolResultReported)
        ]
        await connection.close()
        self.assertEqual(len(server.calls("tools/call")), 11)
        self.assertEqual([code_of(output) for output in outputs], ["tool_failed"])
