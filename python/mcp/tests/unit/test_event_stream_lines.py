# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The SSE reader's line ends across chunks (`lugos-2gf`), as Rust reads them since M22 T9 (N7).

The event-stream format ends a line with CRLF, a lone LF or a lone CR (WHATWG HTML, "Parsing an
event stream"), so a CR that ends one chunk and the LF that begins the next are one line end; the
reference's parser (`eventsource-parser`, under the official MCP client) holds such a CR until the
next chunk. Read as two, the LF would be an empty line that dispatches the event before its last
`data:` line arrives.
"""

import json
from collections.abc import Sequence
from typing import Never

from lugos.core import HttpResponse, JsonValue, Tool, ToolResultReported
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase

from ..support.exchanges import chunks
from ..support.runs import call_turn, scripted_agent, text_turn
from ..support.server import McpServer, Recorded, tool


def split_after_cr(recorded: Recorded) -> HttpResponse:
    """Return the answer to `recorded` as an SSE stream whose event spans two `data:` lines
    ending in CRLF, cut into chunks after each CR, with an empty chunk before each LF.
    """
    id = json.dumps(recorded.body.get("id"))
    result = '"result":{"resultType":"complete","content":[{"type":"text","text":"whole"}]}}'
    text = f'event: message\r\ndata: {{"jsonrpc":"2.0","id":{id},\r\ndata: {result}\r\n\r\n'
    parts = [part.encode() for part in text.replace("\r", "\r\0\0").split("\0")]
    return HttpResponse(
        status=200, headers={"content-type": "text/event-stream"}, body=chunks(*parts)
    )


class EventStreamLinesTest(OfflineAsyncTestCase):
    """A CRLF split between two chunks of an SSE answer."""

    async def test_a_crlf_split_between_chunks(self) -> None:
        """Given an SSE answer whose every chunk ends with the CR of a CRLF, the next but an
        empty one beginning with its LF, when a tool call reads it, then the event's two data
        lines make one JSON answer
        """

        def wire(recorded: Recorded, _index: int) -> HttpResponse | None:
            return split_after_cr(recorded) if recorded.method == "tools/call" else None

        server = McpServer("split", [tool("echo")], wire=wire)
        connection = await connect_mcp(url="http://split.test/mcp", transport=server)
        tools: Sequence[Tool[Never]] = connection.tools
        agent, _ = scripted_agent(tools, [call_turn(("echo", {})), text_turn("Done.")])
        outputs: list[JsonValue] = [
            event.result.output
            async for event in agent.run("Go.")
            if isinstance(event, ToolResultReported)
        ]
        self.assertEqual(outputs, [[{"type": "text", "text": "whole"}]])
