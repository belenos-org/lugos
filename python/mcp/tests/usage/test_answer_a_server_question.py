# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/answer-a-server-question.test.ts
"""Task: answer a question a server asks during a tool call (an input-required round).

The README's server-questions program runs the round trip across two connections; this file shows
what the retry sends the server, and what happens to an answer the form refuses, to a denied
question and to a state the server no longer accepts.
"""

import json
from collections.abc import Sequence
from typing import Never

from lugos.core import (
    Agent,
    Approved,
    Budget,
    Denied,
    Elicitation,
    HttpResponse,
    JsonValue,
    RunHandle,
    Tool,
    ToolResult,
    ToolResultReported,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.runs import call_turn, text_turn
from ..support.server import (
    YES_NO,
    McpServer,
    Recorded,
    Retry,
    form,
    input_required,
    json_response,
    text_result,
    tool,
)

URL = "http://deployer.test/mcp"


class Deployer:
    """A server whose `deploy` tool asks one form question with a request state, then deploys."""

    def __init__(self, message: str, state: str) -> None:
        """Ask `message`, keeping `state` with the server's question."""
        self.message, self.state, self.ran = message, state, 0
        self.server = McpServer(
            "deployer", [tool("deploy", "Deploys the release.")], call=self.call
        )

    def call(self, _name: str, _args: dict[str, JsonValue], retry: Retry) -> dict[str, JsonValue]:
        """Ask, or deploy with the answer under `confirm`."""
        self.ran += 1
        answers = retry.input_responses
        if not isinstance(answers, dict) or "confirm" not in answers:
            return input_required({"confirm": form(self.message, YES_NO)}, self.state)
        compact = json.dumps(answers["confirm"], separators=(",", ":"))
        return text_result(f"deployed: {compact}")


async def tool_results(handle: RunHandle) -> list[ToolResult]:
    """Return the tool results among a run's events."""
    return [event.result async for event in handle if isinstance(event, ToolResultReported)]


class AnswerAServerQuestionTest(OfflineAsyncTestCase):
    """answer a server’s question."""  # noqa: RUF002 (the reference's apostrophe)

    async def test_resume_from_json(self) -> None:
        """FR-MCP6: given a server whose tool asks one form question with a requestState, when a
        new connection resumes the run from JSON approved, then it ends end, the retry carries
        the answer under its key with that requestState and its own JSON-RPC id, and a resume
        after the state expired gives tool_failed
        """
        state = ' eyJub25jZSI6MX0=.sig {"not":"parsed"} '  # opaque: sent back byte for byte
        deployer = Deployer("Deploy to production?", state)

        # Each process defines the agent over its own connection's tools; the scripted model of
        # the first one calls the tool, the second one's writes the answer.
        def agent(tools: Sequence[Tool[Never]], calls: bool) -> Agent:
            turn = call_turn(("deploy", {"env": "prod"})) if calls else text_turn("Released.")
            return define_agent(
                name="release", model=fake_model([turn]), tools=tools, budget=Budget(max_steps=2)
            )

        first = await connect_mcp(url=URL, transport=deployer.server)
        asked = await agent(first.tools, True).run("Ship it.").result
        await first.close()
        self.assertEqual(str(asked.stop_reason), "interrupted")
        assert asked.state is not None
        saved = json.dumps(run_state_to_json(asked.state))

        # Later, maybe in another process: a new connection lists the tools again.
        restored = run_state_from_json(json.loads(saved))
        (question,) = restored.approvals
        self.assertEqual(
            question.elicitation,
            Elicitation(message="Deploy to production?", requested_schema=YES_NO),
        )
        second = await connect_mcp(url=URL, transport=deployer.server)
        approvals = {question.request_id: Approved(content={"ok": True})}
        resumed = agent(second.tools, False).run(resume=restored, approvals=approvals)
        results = await tool_results(resumed)
        result = await resumed.result
        await second.close()

        self.assertEqual(str(result.stop_reason), "end")
        accepted = {"confirm": {"action": "accept", "content": {"ok": True}}}
        compact = json.dumps(accepted["confirm"], separators=(",", ":"))
        self.assertEqual(
            [result.output for result in results],
            [[{"type": "text", "text": f"deployed: {compact}"}]],
        )
        self.assertEqual(deployer.ran, 2)
        call, retry = deployer.server.calls("tools/call")
        self.assertNotIn("requestState", call.params)
        self.assertNotIn("inputResponses", call.params)
        self.assertEqual(retry.params["arguments"], {"env": "prod"})
        self.assertEqual(retry.params["inputResponses"], accepted)
        self.assertEqual(retry.params["requestState"], state)
        # MCP 2026-07-28: the retry's id differs from the first request's, across connections.
        self.assertIsNotNone(retry.body.get("id"))
        self.assertNotEqual(retry.body.get("id"), call.body.get("id"))
        # The client declares the form elicitation capability only, on every request.
        for recorded in deployer.server.requests:
            meta = recorded.params["_meta"]
            assert isinstance(meta, dict)
            self.assertEqual(
                meta["io.modelcontextprotocol/clientCapabilities"], {"elicitation": {"form": {}}}
            )

        # Much later, the same saved state is resumed once more, and the server no longer accepts
        # its requestState: it answers the retry with an error, which the model receives as a
        # value.
        def expire(recorded: Recorded, _index: int) -> HttpResponse | None:
            if recorded.method != "tools/call":
                return None
            error: JsonValue = {"code": -32602, "message": "requestState expired, ask again"}
            return json_response({"jsonrpc": "2.0", "id": recorded.body["id"], "error": error})

        deployer.server.wire = expire
        again = run_state_from_json(json.loads(saved))
        third = await connect_mcp(url=URL, transport=deployer.server)
        late = agent(third.tools, False).run(resume=again, approvals=approvals)
        late_results = await tool_results(late)
        await third.close()

        self.assertEqual(str((await late.result).stop_reason), "end")
        self.assertEqual([result.kind for result in late_results], ["error"])
        output = late_results[0].output
        assert isinstance(output, dict)
        self.assertEqual(output["code"], "tool_failed")
        self.assertIn("requestState expired, ask again", str(output["message"]))
        self.assertEqual(deployer.ran, 2)

    async def test_refused_answers(self) -> None:
        """FR-MCP8: given a resumed approval whose content fails the server’s form (written to the
        state without the desk), when the run resumes, then the model receives an input_invalid
        error and no retry is sent; resumed denied with a reason instead, the model receives a
        denied error carrying that reason and the server is not called again
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        deployer = Deployer("Deploy?", "kept-by-the-server")
        connection = await connect_mcp(url=URL, transport=deployer.server)
        agent = define_agent(
            name="release",
            model=fake_model(
                [
                    call_turn(("deploy", {})),
                    text_turn("Not deployed."),
                    text_turn("Not deployed today."),
                ]
            ),
            tools=connection.tools,
            budget=Budget(max_steps=2),
        )
        asked = await agent.run("Ship it.").result
        assert asked.state is not None
        request_id = asked.state.approvals[0].request_id
        # lugos.hitl's desk checks the content against the form; written directly, it is checked
        # again before anything is sent.
        resumed = agent.run(
            resume=asked.state, approvals={request_id: Approved(content={"ok": "yes"})}
        )
        results = await tool_results(resumed)
        # A denial (or a decline, or a cancel) is not sent to the server either: write the
        # reason for the model.
        denied = agent.run(
            resume=asked.state, approvals={request_id: Denied(reason="no deploys on Friday")}
        )
        results += await tool_results(denied)
        await connection.close()

        self.assertEqual(str((await resumed.result).stop_reason), "end")
        self.assertEqual(str((await denied.result).stop_reason), "end")
        invalid, refused = (result.output for result in results)
        assert isinstance(invalid, dict)
        self.assertEqual(invalid["code"], "input_invalid")
        self.assertEqual(refused, {"code": "denied", "message": "no deploys on Friday"})
        self.assertEqual(deployer.ran, 1)
