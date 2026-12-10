# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/conformance/request-state.test.ts
"""FR-CF3: the `sep-2322-client-request-state` client scenario, ported in process.

The server is the scenario's mock and records each check as the mock does; the answer without
`resultType` is a hand-written wire answer.
"""

import asyncio
import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from functools import partial
from typing import Never

from lugos.core import HttpResponse, JsonValue, ModelRequest, ModelStreamPart, Tool
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase

from ..support.checks import failed_checks
from ..support.exchanges import scenario
from ..support.live import MCP_URL, listed_tools
from ..support.runs import call_turn, resume_approved, scripted_agent, text_turn, tool_results_in
from ..support.server import (
    McpServer,
    Recorded,
    Retry,
    form,
    input_required,
    json_response,
    text_result,
)

CHECK_IDS = {
    "MRTRClientRequestStateEchoed": "sep-2322-client-request-state-echoed",
    "MRTRClientJsonRpcIdDifferent": "sep-2322-client-jsonrpc-id-different",
    "MRTRClientNoStateOmitted": "sep-2322-client-no-state-omitted",
    "MRTRClientParallelIsolation": "sep-2322-client-parallel-isolation",
    "DefaultResultTypeComplete": "sep-2322-default-result-type-complete",
}
"""Each asserted check of the fixture, by name, and the id the mock records it under."""
CHECK = {
    "echoed": "sep-2322-client-request-state-echoed",
    "id_different": "sep-2322-client-jsonrpc-id-different",
    "no_state": "sep-2322-client-no-state-omitted",
    "isolation": "sep-2322-client-parallel-isolation",
    "result_type": "sep-2322-default-result-type-complete",
}
FORM: JsonValue = {
    "type": "object",
    "properties": {"confirmed": {"type": "boolean", "description": "Confirm?"}},
}


@dataclass
class RequestStateMock:
    """The scenario's mock: each tool and the checks it records."""

    outcomes: dict[str, list[str]] = field(default_factory=dict[str, list[str]])
    original: JsonValue = None
    sent: str | None = None

    def call(self, name: str, _args: dict[str, JsonValue], retry: Retry) -> dict[str, JsonValue]:
        """Answer one tools/call, recording the checks the mock records."""
        if name == "test_mrtr_echo_state":
            if retry.input_responses is None:
                self.original = retry.id
                self.sent = json.dumps({"nonce": "nonce-1", "originalId": retry.id})
                return input_required(
                    {"confirm": form("Please confirm to continue", FORM)}, self.sent
                )
            errors: list[str] = []
            if retry.request_state is None:
                errors.append("Client did not include requestState in retry")
            elif retry.request_state != self.sent:
                errors.append("requestState was not echoed back exactly")
            self.outcomes[CHECK["echoed"]] = errors
            same = retry.id == self.original
            self.outcomes[CHECK["id_different"]] = (
                [f"JSON-RPC id is the same on retry ({retry.id})"] if same else []
            )
            return text_result("echo-state-ok")
        if name == "test_mrtr_no_state":
            if retry.input_responses is None:
                ask = form("Please confirm to continue (no state test)", FORM)
                return input_required({"confirm": ask})
            state = retry.request_state
            self.outcomes[CHECK["no_state"]] = (
                [] if state is None else [f'Client included requestState ("{state}")']
            )
            return text_result("no-state-ok")
        isolation: list[str] = []
        if retry.input_responses is not None:
            isolation.append("Unrelated tool call included inputResponses")
        if retry.request_state is not None:
            isolation.append("Unrelated tool call included requestState")
        self.outcomes[CHECK["isolation"]] = isolation
        return text_result("unrelated-ok")

    def wire(self, recorded: Recorded, _index: int) -> HttpResponse | None:
        """Return the answer without `resultType`, which a 2026-07-28 server never sends."""
        if (
            recorded.method != "tools/call"
            or recorded.params.get("name") != "test_mrtr_no_result_type"
        ):
            return None
        retried = "inputResponses" in recorded.params
        self.outcomes[CHECK["result_type"]] = (
            ["Client retried with inputResponses"] if retried else []
        )
        text = "unexpected-retry" if retried else "no-result-type-test-ok"
        result: dict[str, JsonValue] = {"content": [{"type": "text", "text": text}]}
        if retried:
            result["resultType"] = "complete"
        return json_response({"jsonrpc": "2.0", "id": recorded.body.get("id"), "result": result})

    def verdict(self, check_id: str) -> bool | str:
        """Return a check's outcome; one never recorded fails."""
        errors = self.outcomes.get(check_id)
        if errors is None:
            return "Tool was not called by client or MRTR flow not completed"
        return not errors or "; ".join(errors)


def text(value: str) -> JsonValue:
    """Return a text-only output."""
    return [{"type": "text", "text": value}]


def outputs_of(request: ModelRequest) -> list[JsonValue]:
    """Return the outputs of the tool results the model received in `request`."""
    results = tool_results_in(request)
    return [result["output"] for result in results if isinstance(result, dict)]


def calling(*names: str) -> list[list[ModelStreamPart]]:
    """Return a script that calls `names` with no arguments, then ends."""
    empty: JsonValue = {}
    return [call_turn(*((name, empty) for name in names)), text_turn("Done.")]


class RequestStateTest(OfflineAsyncTestCase):
    """the sep-2322-client-request-state scenario."""

    async def test_request_state(self) -> None:
        """FR-CF3: given the sep-2322-client-request-state scenario, reproduced on the server, when
        runs are resumed approved, two of them in parallel, then every check of the scenario holds:
        the exact requestState echo, a new id, no requestState when absent, the parallel retries
        isolated, an answer without resultType never retried; that answer ends the call tool_failed
        """
        fixture = scenario("sep-2322-client-request-state")
        mock = RequestStateMock()
        server = McpServer(
            "mrtr-mock-server", listed_tools(fixture), call=mock.call, wire=mock.wire
        )
        connection = await connect_mcp(url=MCP_URL, transport=server)
        tools: Sequence[Tool[Never]] = connection.tools
        echo, echo_model = scripted_agent(tools, calling("test_mrtr_echo_state"), ids="mr-")
        no_state, no_state_model = scripted_agent(tools, calling("test_mrtr_no_state"), ids="mr-")
        other, other_model = scripted_agent(
            tools, calling("test_mrtr_unrelated", "test_mrtr_no_result_type"), ids="mr-"
        )
        echo_asked = await echo.run("Echo the state.").result
        no_state_asked = await no_state.run("Use no state.").result
        self.assertEqual(
            [str(echo_asked.stop_reason), str(no_state_asked.stop_reason)],
            ["interrupted", "interrupted"],
        )
        assert echo_asked.state is not None and no_state_asked.state is not None

        content: JsonValue = {"confirmed": True}
        finished = await asyncio.gather(
            resume_approved(echo, echo_asked.state, content).result,
            resume_approved(no_state, no_state_asked.state, content).result,
            other.run("Call the other tools.").result,
        )
        await connection.close()

        self.assertEqual([str(result.stop_reason) for result in finished], ["end", "end", "end"])
        self.assertEqual(outputs_of(echo_model.requests[1]), [text("echo-state-ok")])
        self.assertEqual(outputs_of(no_state_model.requests[1]), [text("no-state-ok")])
        # The 2026-07-28 schema requires resultType of servers on that version: the answer
        # without it is sent once and ends the call tool_failed.
        unrelated, no_result_type = outputs_of(other_model.requests[1])
        self.assertEqual(unrelated, text("unrelated-ok"))
        assert isinstance(no_result_type, dict)
        self.assertEqual(no_result_type["code"], "tool_failed")
        calls = [
            r
            for r in server.calls("tools/call")
            if r.params.get("name") == "test_mrtr_no_result_type"
        ]
        self.assertEqual(len(calls), 1)
        verdicts = {name: partial(mock.verdict, CHECK_IDS[name]) for name in CHECK_IDS}
        self.assertEqual(failed_checks(fixture["checks"], verdicts), [])
