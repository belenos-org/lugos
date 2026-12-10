# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/conformance/client-parse.test.ts
"""FR-ACF2: the ACTS client parse tests (draft), ported offline (ADR 0011, section 11).

Each golden payload of the fixture is served, changed only by the adaptations its entry lists, by
a hand-written wire fixture after a fixed card, and a run calls the remote agent's tool once: lugos
checks its own mapping (a value, an ask or a `tool_failed` error), not only parsing.
"""

import json
from dataclasses import dataclass

from lugos.a2a import connect_a2a
from lugos.core import JsonValue, RunResult, ToolResult, tool_result_to_json
from lugos.testing import OfflineAsyncTestCase

from ..support.runs import call_turn, scripted_agent, text_turn, tool_results_in
from ..support.server import AGENT_URL, CARD_URL, RPC_URL, agent_card
from ..support.transport import SEND_MESSAGE, TestTransport
from ..support.wire import wire_fixture
from .fixture import applicable, served


@dataclass(frozen=True, slots=True, kw_only=True)
class Parsed:
    """A run over one golden payload."""

    result: RunResult
    results: list[ToolResult]
    """The tool results of the model's second request, when the run made one."""
    sent: list[str]
    """The requests the test transport recorded, as `<method> <url> <JSON-RPC method>`."""
    refused: list[str]


async def parse(id: str) -> Parsed:
    """Serve the golden payload of `id` after a fixed card, and run one call of the tool."""
    wire = TestTransport(wire_fixture(AGENT_URL, agent_card(), [served(applicable(id))]))
    connection = await connect_a2a(url=AGENT_URL, transport=wire, name="weather")
    scripted = scripted_agent(
        [connection.tool], [call_turn("weather", "What is the weather?"), text_turn("Done.")]
    )
    result = await scripted.agent.run("Ask the remote agent.").result
    return Parsed(
        result=result,
        results=tool_results_in(scripted.model.requests, 1),
        sent=[
            " ".join([recorded.method, recorded.url, recorded.rpc_method or ""]).strip()
            for recorded in wire.requests
        ],
        refused=list(wire.refused),
    )


def value(output: JsonValue) -> list[ToolResult]:
    """Return the one tool result the model received, as a value."""
    return [ToolResult(call_id="call-1", name="weather", kind="value", output=output)]


class ClientParseTest(OfflineAsyncTestCase):
    """the ACTS client parse tests."""

    async def test_client_parse(self) -> None:
        """FR-ACF2: given the golden payloads of CLIENT-PARSE-001 to -006, each served byte for
        byte except the adaptations the fixture of FR-ACF1 lists for it, by a hand-written wire
        fixture after a fixed card, when a run calls the tool once per payload, then 001 (a
        completed task) and 003 give values holding the artifacts’ text and the task’s ids; 002
        (a direct message) a value without taskId; 004 (a JSON-RPC error envelope) a tool_failed
        error naming the error; 005 (INPUT_REQUIRED with a status message) an interrupt whose
        message is the status text; 006 (text, data, raw and url parts) a value whose text, data
        and files hold the parts in order, the url part by reference and the raw part as {
        filename?, mediaType?, bytes } with its byte count and no content
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        one = await parse("CLIENT-PARSE-001")
        two = await parse("CLIENT-PARSE-002")
        three = await parse("CLIENT-PARSE-003")
        four = await parse("CLIENT-PARSE-004")
        five = await parse("CLIENT-PARSE-005")
        six = await parse("CLIENT-PARSE-006")

        for parsed in (one, two, three, four, five, six):
            self.assertEqual(parsed.sent, [f"GET {CARD_URL}", f"POST {RPC_URL} {SEND_MESSAGE}"])
            self.assertEqual(parsed.refused, [])

        self.assertEqual(one.result.stop_reason, "end")
        self.assertEqual(
            one.results,
            value({"text": "hello world", "taskId": "task-abc-123", "contextId": "ctx-001"}),
        )
        self.assertEqual(three.result.stop_reason, "end")
        self.assertEqual(
            three.results,
            value(
                {
                    "text": "result text",
                    "data": [{"key": "value"}],
                    "taskId": "task-xyz-789",
                    "contextId": "ctx-002",
                }
            ),
        )

        self.assertEqual(two.result.stop_reason, "end")
        self.assertEqual(two.results, value({"text": "I can help with that"}))

        self.assertEqual(four.result.stop_reason, "end")
        [failed] = four.results
        self.assertEqual((failed.call_id, failed.kind), ("call-1", "error"))
        output = failed.output if isinstance(failed.output, dict) else {}
        self.assertEqual(output.get("code"), "tool_failed")
        self.assertIn("TaskNotFoundError", str(output.get("message")))

        self.assertEqual(five.result.stop_reason, "interrupted")
        self.assertEqual(five.results, [])
        approvals = five.result.state.approvals if five.result.state is not None else ()
        self.assertEqual(
            [r.elicitation.message if r.elicitation is not None else None for r in approvals],
            ["Please provide more details"],
        )

        self.assertEqual(six.result.stop_reason, "end")
        self.assertEqual(
            six.results,
            value(
                {
                    "text": "Plain text result",
                    "data": [{"temperature": 72.5, "unit": "fahrenheit"}],
                    "files": [
                        {"filename": "report.pdf", "mediaType": "application/pdf", "bytes": 8},
                        {
                            "url": "https://example.com/report.pdf",
                            "filename": "report.pdf",
                            "mediaType": "application/pdf",
                        },
                    ],
                    "taskId": "task-mixed-001",
                    "contextId": "ctx-mixed-001",
                }
            ),
        )
        self.assertNotIn(
            "JVBERi0xLjQ=", json.dumps([tool_result_to_json(part) for part in six.results])
        )
