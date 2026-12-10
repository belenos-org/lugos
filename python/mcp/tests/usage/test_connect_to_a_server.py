# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/connect-to-a-server.test.ts
"""Task: connect to an MCP server and give its tools to an agent.

The README's minimal example runs the shortest program (connect, run, close); this file shows what
the connection gives you and what it refuses. The server is the test's own, answering in process;
an application passes its HTTP transport and a real URL.
"""

import inspect
import json
import math

import lugos.mcp
from lugos.core import (
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    LugosConfigError,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolResultReported,
    define_agent,
)
from lugos.mcp import McpConnection, connect_mcp
from lugos.testing import OfflineAsyncTestCase, fake_model, sequential_ids

from ..support.exchanges import chunks
from ..support.server import McpServer, Recorded, answering, json_response, tool


def calls(name: str, input: str = "{}") -> list[ToolCall | FinishPart]:
    """Return a model turn that calls `name` with `input`."""
    return [
        ToolCall(call_id="c1", name=name, input=input),
        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
    ]


def says(text: str) -> list[TextDeltaPart | FinishPart]:
    """Return a model turn that ends the run with `text`."""
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


def clock() -> McpServer:
    """Return a server with one tool, `now`."""
    return McpServer("clock", [tool("now", "Tells the time.")], call=answering("noon"))


class ConnectToAServerTest(OfflineAsyncTestCase):
    """connect to an MCP server."""

    async def test_tools_of_a_server(self) -> None:
        """FR-MCP1: given a server listing three tools over two pages, one with an outputSchema,
        when connectMcp connects with headers and a prefix and a run calls it, then tools are
        prefixed with the server’s descriptions and inputSchemas, the model gets the
        structuredContent as is, and requests carry headers
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        listed = [
            tool(
                "search",
                "Searches the catalogue.",
                inputSchema={
                    "type": "object",
                    "properties": {"query": {"type": "string"}},
                    "required": ["query"],
                },
            ),
            tool(
                "total",
                "Sums an order.",
                inputSchema={"type": "object", "properties": {"order": {"type": "string"}}},
                outputSchema={"type": "object", "properties": {"total": {"type": "number"}}},
            ),
            # No description: lugos invents none.
            tool("ping", inputSchema={"type": "object"}),
        ]
        # structuredContent that does not match total's outputSchema: lugos passes it as is.
        mismatch: JsonValue = {"total": "not a number", "extra": True}

        def answer(recorded: Recorded, _index: int) -> HttpResponse | None:
            if recorded.method != "tools/call":
                return None
            result: JsonValue = {
                "resultType": "complete",
                "content": [],
                "structuredContent": mismatch,
            }
            return json_response({"jsonrpc": "2.0", "id": recorded.body["id"], "result": result})

        # tools/list answers pages of two tools.
        server = McpServer("catalogue", listed, page_size=2, wire=answer)
        reads = 0

        def headers() -> dict[str, str]:
            nonlocal reads
            reads += 1  # read at each request: a rotated token is used without reconnecting
            return {"authorization": f"Bearer token-{reads}"}

        connection = await connect_mcp(
            url="http://catalogue.test/mcp", transport=server, headers=headers, prefix="s_"
        )

        self.assertEqual(
            [(tool.name, tool.description) for tool in connection.tools],
            [
                ("s_search", "Searches the catalogue."),
                ("s_total", "Sums an order."),
                ("s_ping", ""),
            ],
        )
        self.assertEqual(
            [tool.input_schema for tool in connection.tools],
            [listed_tool["inputSchema"] for listed_tool in listed],
        )
        # The server validates the arguments: lugos adds no validate of its own.
        self.assertTrue(all(tool.validate is None for tool in connection.tools))
        self.assertEqual(
            [recorded.method for recorded in server.requests],
            ["server/discover", "tools/list", "tools/list"],
        )

        agent = define_agent(
            name="cashier",
            model=fake_model([calls("s_total", '{"order":"o-1"}'), says("Done.")]),
            tools=connection.tools,
            budget=Budget(max_steps=2),
        )
        events = [event async for event in agent.run("What is the total of o-1?")]
        await connection.close()

        results = [event.result for event in events if isinstance(event, ToolResultReported)]
        self.assertEqual(
            [(result.name, result.kind, result.output) for result in results],
            [("s_total", "value", mismatch)],
        )
        self.assertEqual(len(server.calls("tools/call")), 1)
        self.assertEqual(reads, len(server.requests))
        self.assertEqual(
            [recorded.header("authorization") for recorded in server.requests],
            [f"Bearer token-{index + 1}" for index in range(len(server.requests))],
        )

    async def test_distinct_ids(self) -> None:
        """given an IdGen and the url given as a URL object, when two connections are made, then
        every request goes to that URL and each connection tags every JSON-RPC request id with
        its own lugos-<id>: prefix
        """
        server = clock()
        # sequential_ids (from lugos.testing) makes the prefixes predictable in tests.
        ids = sequential_ids("conn-")
        first = await connect_mcp(url="http://clock.test/mcp", transport=server, ids=ids)
        await first.close()
        second = await connect_mcp(url="http://clock.test/mcp", transport=server, ids=ids)
        await second.close()

        self.assertEqual(
            {recorded.request.url for recorded in server.requests}, {"http://clock.test/mcp"}
        )
        sent = [str(recorded.body["id"]) for recorded in server.requests]
        self.assertGreater(len(sent), 2)
        for id in sent:
            self.assertRegex(id, r"^lugos-conn-[12]:")
        self.assertTrue(any(id.startswith("lugos-conn-1:") for id in sent))
        self.assertTrue(any(id.startswith("lugos-conn-2:") for id in sent))

    async def test_closed_connection(self) -> None:
        """given a closed connection, when a run calls one of its tools, then the model receives
        a tool_failed error and nothing is sent to the server
        """
        server = clock()
        connection = await connect_mcp(url="http://clock.test/mcp", transport=server)
        # close() ends the session: close each connection once its runs are over.
        await connection.close()
        after_close = len(server.requests)

        agent = define_agent(
            name="late",
            model=fake_model([calls("now"), says("The server is gone.")]),
            tools=connection.tools,
            budget=Budget(max_steps=2),
        )
        events = [event async for event in agent.run("What time is it?")]

        results = [event.result for event in events if isinstance(event, ToolResultReported)]
        self.assertEqual([result.kind for result in results], ["error"])
        output = results[0].output
        assert isinstance(output, dict)
        self.assertEqual(output["code"], "tool_failed")
        self.assertIsInstance(output["message"], str)
        self.assertEqual(len(server.requests), after_close)

    async def test_refused_options(self) -> None:
        """given options lugos cannot use (maxRounds 0, negative or fractional, a URL that does
        not parse), when connectMcp is called, then it rejects with LugosConfigError and sends
        nothing
        """
        sent: list[str] = []

        class Failing:
            async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
                sent.append(str(request))
                return HttpResponse(status=500, headers={}, body=chunks())

        url = "http://tools.test/mcp"
        for max_rounds in (0, -1, True):
            with self.subTest(max_rounds=max_rounds), self.assertRaises(LugosConfigError):
                await connect_mcp(url=url, transport=Failing(), max_rounds=max_rounds)
        # A fractional or NaN max_rounds is not an int: the type checker refuses it, and so does
        # connect_mcp when the call is not checked.
        untyped = getattr(lugos.mcp, "connect_mcp")  # noqa: B009 (a float: not typable)
        for max_rounds in (2.5, math.nan):
            with self.subTest(max_rounds=max_rounds), self.assertRaises(LugosConfigError):
                await untyped(url=url, transport=Failing(), max_rounds=max_rounds)
        with self.assertRaises(LugosConfigError):
            await connect_mcp(url="not a url", transport=Failing())
        self.assertEqual(sent, [])

    async def test_types(self) -> None:
        """given the types of @lugos/mcp, when an application writes its options, then fetch and
        url are required and the connection holds plain core Tools
        """
        parameters = inspect.signature(connect_mcp).parameters
        required = [p.name for p in parameters.values() if p.default is inspect.Parameter.empty]
        # There is no default transport and no default server; every option is keyword-only.
        self.assertEqual(required, ["url", "transport"])
        self.assertTrue(all(p.kind is inspect.Parameter.KEYWORD_ONLY for p in parameters.values()))
        connection = await connect_mcp(url="http://clock.test/mcp", transport=clock())
        self.assertIsInstance(connection, McpConnection)
        self.assertIsInstance(connection.tools, tuple)
        for listed in connection.tools:
            self.assertIsInstance(listed, Tool)
        self.assertEqual(json.dumps([tool.name for tool in connection.tools]), '["now"]')
        await connection.close()
