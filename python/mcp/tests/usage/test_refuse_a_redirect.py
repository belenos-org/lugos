# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/refuse-a-redirect.test.ts
"""Task: make sure requests and credentials go only to the server URL you gave.

The guide's "Failure cases" section says it: no redirect is followed, on the server's origin or
elsewhere, so a 3xx answer cannot carry a request and its `authorization` header to a URL you did
not name. At connection the redirect is an unavailable server; during a tool call the model
receives a tool_failed error. The transport below returns the 3xx as it came, so a client that
followed it would send a second request.
"""

from lugos.core import HttpResponse, LugosError, ToolResultReported
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase

from ..support.exchanges import chunks
from ..support.runs import call_turn, scripted_agent, text_turn
from ..support.server import McpServer, Recorded, Wire, tool

URL = "http://tickets.test/mcp"
REDIRECTS = [
    # A same-origin 307 keeps the method and the body: a client allowed to follow it re-POSTs.
    (307, "http://tickets.test/mcp/v2"),
    (302, "http://elsewhere.test/mcp"),
]


def redirecting(redirected: str, status: int, location: str) -> McpServer:
    """Return a server listing one tool, `open`, that answers `redirected` with `status`."""

    def wire(recorded: Recorded, _index: int) -> HttpResponse | None:
        if recorded.method != redirected:
            return None
        return HttpResponse(status=status, headers={"location": location}, body=chunks())

    moved: Wire = wire
    return McpServer("tickets", [tool("open")], wire=moved)


def sent(server: McpServer) -> list[tuple[str, str | None, str | None]]:
    """Return the URL, JSON-RPC method and authorization header of each request sent."""
    return [(r.request.url, r.method, r.header("authorization")) for r in server.requests]


def credentials() -> dict[str, str]:
    """Return the caller's credentials, read at each request."""
    return {"authorization": "Bearer secret"}


class RefuseARedirectTest(OfflineAsyncTestCase):
    """refuse a redirect."""

    async def test_at_connection(self) -> None:
        """given a server answering its first request with a same-origin 307 or a cross-origin
        302, when connectMcp connects with credentials, then it rejects with LugosError code
        mcp_unavailable naming the redirect, and no second request is sent
        """
        for status, location in REDIRECTS:
            with self.subTest(status):
                server = redirecting("server/discover", status, location)
                with self.assertRaises(LugosError) as raised:
                    await connect_mcp(url=URL, transport=server, headers=credentials)
                self.assertEqual(raised.exception.code, "mcp_unavailable")
                message = f"HTTP {status}, a redirect lugos does not follow"
                self.assertIn(message, str(raised.exception))
                self.assertEqual(sent(server), [(URL, "server/discover", "Bearer secret")])

    async def test_during_a_tool_call(self) -> None:
        """given a connected server answering a tools/call with a same-origin 307 or a
        cross-origin 302, when a run calls its tool, then the model receives a tool_failed error
        naming the redirect, the run goes on, and the tools/call is sent once, to the server URL
        only
        """
        for status, location in REDIRECTS:
            with self.subTest(status):
                server = redirecting("tools/call", status, location)
                connection = await connect_mcp(url=URL, transport=server, headers=credentials)
                agent, _ = scripted_agent(
                    connection.tools,
                    [call_turn(("open", {})), text_turn("The ticket could not be opened.")],
                    name="helpdesk",
                    max_steps=2,
                )
                handle = agent.run("Open a ticket.")
                results = [e.result async for e in handle if isinstance(e, ToolResultReported)]
                await connection.close()

                self.assertEqual([result.kind for result in results], ["error"])
                output = results[0].output
                assert isinstance(output, dict)
                self.assertEqual(output.get("code"), "tool_failed")
                message = output.get("message")
                assert isinstance(message, str)
                self.assertIn(f"HTTP {status}, a redirect lugos does not follow", message)
                self.assertEqual((await handle.result).stop_reason, "end")
                calls = [request for request in sent(server) if request[1] == "tools/call"]
                self.assertEqual(calls, [(URL, "tools/call", "Bearer secret")])
                self.assertTrue(all(request[0] == URL for request in sent(server)))
