# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The reference's texts and rounds where M22's judgment found Python apart (`lugos-ftj`).

Rust was aligned in M22 T9; these checks hold Python to the same reference: the official
client's "Version negotiation probe failed: " prefix on a transport error of the
`server/discover` probe, its "Not connected" for a tool call after `close()`, questions asked in
`Object.keys(…).sort()` order (UTF-16 code units, so U+1F600 comes before U+FF61), and a carried
round that is not a whole number from 0 below 2^64 refused as a carry lugos did not write (D-56).
"""

from collections.abc import Sequence
from typing import Never

from lugos.core import (
    AbortSignal,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosError,
    Tool,
    ToolError,
    ToolResultReported,
)
from lugos.core import ToolElicitation as Ask
from lugos.mcp import connect_mcp
from lugos.mcp._domain.rounds import Send, next_of, start_of
from lugos.testing import OfflineAsyncTestCase

from ..support.runs import call_turn, scripted_agent, text_turn
from ..support.server import YES_NO, McpServer, Retry, form, tool

URL = "http://tools.test/mcp"
FOREIGN = "the MCP call’s carry is not one lugos wrote"  # noqa: RUF001 (the reference's)
QUESTION: dict[str, JsonValue] = {"key": "confirm", "message": "Sure?", "requestedSchema": YES_NO}


def echo(_name: str, args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
    """Return the arguments as structured content."""
    return {"content": [], "structuredContent": args}


class ReferenceTextsTest(OfflineAsyncTestCase):
    """lugos.mcp's texts and rounds, against the reference's."""

    async def test_probe_prefix(self) -> None:
        """Given a transport that raises on the server/discover probe, when connect_mcp connects,
        then the mcp_unavailable text carries the SDK's "Version negotiation probe failed: "
        prefix before the transport's message
        """

        class Raising:
            async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
                raise OSError("connection refused")

        with self.assertRaises(LugosError) as raised:
            await connect_mcp(url=URL, transport=Raising())
        self.assertEqual(raised.exception.code, "mcp_unavailable")
        self.assertEqual(
            str(raised.exception),
            f"MCP server {URL}: Version negotiation probe failed: connection refused",
        )

    async def test_not_connected(self) -> None:
        """Given a closed connection, when a run calls one of its tools, then the tool call ends
        tool_failed with the SDK's text "Not connected" and nothing is sent
        """
        server = McpServer("echo", [tool("echo")], call=echo)
        connection = await connect_mcp(url=URL, transport=server)
        await connection.close()
        tools: Sequence[Tool[Never]] = connection.tools
        agent, _ = scripted_agent(tools, [call_turn(("echo", {})), text_turn("Done.")])
        outputs = [
            event.result.output
            async for event in agent.run("Go.")
            if isinstance(event, ToolResultReported)
        ]
        self.assertEqual(outputs, [{"code": "tool_failed", "message": "Not connected"}])
        self.assertEqual(server.calls("tools/call"), [])

    def test_question_order(self) -> None:
        """Given an input_required result asking two questions keyed ｡ (U+FF61) and 😀 (U+1F600),
        when the next step is read, then the 😀 question is asked first and the carry keeps the
        reference's UTF-16 order
        """
        result: dict[str, JsonValue] = {
            "resultType": "input_required",
            "inputRequests": {"｡": form("Second?", YES_NO), "😀": form("First?", YES_NO)},
        }
        step = next_of(result, 0, 10)
        assert isinstance(step, Ask)
        self.assertEqual(step.elicitation.message, "First?")
        carry = step.carry
        assert isinstance(carry, dict) and isinstance(carry["pending"], list)
        keys = [q["key"] for q in carry["pending"] if isinstance(q, dict)]
        self.assertEqual(keys, ["😀", "｡"])

    def test_carried_rounds(self) -> None:
        """Given carries whose round is 2.5, -1, 1e20, 2^64 or 2^64 as a float, when the call
        resumes, then each ends tool_failed as a carry lugos did not write (D-56); a round of 3.0
        or 2^64 - 1 is a whole count and is sent as an integer
        """
        carry: dict[str, JsonValue] = {"pending": [QUESTION], "collected": {}}
        for round in (2.5, -1, 1e20, 2**64, float(2**64)):
            with self.subTest(round=round):
                step = start_of({**carry, "round": round}, {"ok": True})
                self.assertEqual(step, ToolError(code="tool_failed", message=FOREIGN))
        for round, sent in ((3.0, 3), (2**64 - 1, 2**64 - 1), (0, 0)):
            with self.subTest(round=round):
                step = start_of({**carry, "round": round}, {"ok": True})
                assert isinstance(step, Send)
                self.assertEqual(step.round, sent)
                self.assertIs(type(step.round), int)
