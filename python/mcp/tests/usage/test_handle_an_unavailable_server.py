# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/handle-an-unavailable-server.test.ts
"""Task: tell an application that its MCP server is unavailable, and rely on an import that does
nothing on its own.

`connect_mcp` speaks MCP 2026-07-28 only, with no fallback: a server that cannot be reached, or
that speaks only an older version, makes it raise `LugosError` code `mcp_unavailable`. The import
runs in a fresh module scope, the package's modules removed from `sys.modules` first.
"""

import importlib
import json
import sys
import threading

from lugos.core import AbortSignal, HttpRequest, HttpResponse, JsonValue, LugosError
from lugos.testing import OfflineAsyncTestCase

from .. import SUITE_DENIAL
from ..support.server import json_response

URL = "http://mcp.test/mcp"


class OlderServer:
    """A server that speaks only MCP 2025-11-25.

    It completes that version's handshake (`initialize`, then `notifications/initialized`) and
    lists one tool, so a client that fell back to it would connect. Before the handshake, it
    refuses every request.
    """

    def __init__(self) -> None:
        """Start with no request received."""
        self.methods: list[str] = []

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Answer as a 2025-11-25 server does."""
        body: JsonValue = json.loads(request.body)
        assert isinstance(body, dict)
        self.methods.append(str(body.get("method", "")))
        session = request.headers.get("mcp-session-id") == "session-1"
        if body.get("method") == "initialize":
            result: JsonValue = {
                "protocolVersion": "2025-11-25",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "older", "version": "1.0.0"},
            }
            return json_response({"jsonrpc": "2.0", "id": body.get("id"), "result": result})
        if session and body.get("method") == "tools/list":
            tools: JsonValue = [{"name": "old", "inputSchema": {"type": "object"}}]
            return json_response(
                {"jsonrpc": "2.0", "id": body.get("id"), "result": {"tools": tools}}
            )
        error: JsonValue = {"code": -32000, "message": "Bad Request: Server not initialized"}
        return json_response({"jsonrpc": "2.0", "id": None, "error": error}, 400)


class Unreachable:
    """A transport whose every request fails, as one to a host that does not resolve."""

    def __init__(self) -> None:
        """Start with no attempt."""
        self.attempts = 0

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Fail, as a transport does when the host does not resolve."""
        self.attempts += 1
        raise OSError("getaddrinfo ENOTFOUND mcp.test")


class HandleAnUnavailableServerTest(OfflineAsyncTestCase):
    """handle an unavailable server."""

    async def test_unavailable(self) -> None:
        """FR-MCP9: given a fresh module scope, a server that speaks only 2025-11-25 and an
        unreachable URL (a fetch that rejects), when @lugos/mcp is imported and connectMcp is
        called, then the import adds no globalThis key, starts no timer and calls no fetch; both
        connections reject with LugosError code mcp_unavailable; the only fetch called is the
        caller’s
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        saved = {
            name: module for name, module in sys.modules.items() if name.startswith("lugos.mcp")
        }
        for name in saved:
            del sys.modules[name]
        try:
            modules = set(sys.modules)
            threads = threading.enumerate()
            attempts = len(SUITE_DENIAL.attempts)
            entry = importlib.import_module("lugos.mcp")
            # The import has no side effect: no thread, no network attempt, no module beyond
            # its own and lugos.core's and lugos.hitl's.
            loaded = {
                name
                for name in set(sys.modules) - modules
                if not name.startswith(("lugos.mcp", "lugos.hitl", "lugos.core"))
            }
            self.assertEqual(loaded, set())
            self.assertEqual(threading.enumerate(), threads)
            self.assertEqual(len(SUITE_DENIAL.attempts), attempts)
            self.assertEqual(entry.__all__, ["McpConnection", "McpToolInfo", "connect_mcp"])
            connect_mcp = entry.connect_mcp

            older = OlderServer()
            with self.assertRaises(LugosError) as refused:
                await connect_mcp(url=URL, transport=older)
            self.assertEqual(refused.exception.code, "mcp_unavailable")
            self.assertGreater(len(older.methods), 0)
            # Pinned to 2026-07-28: the client never falls back to the 2025-11-25 handshake.
            self.assertNotIn("initialize", older.methods)

            unreachable = Unreachable()
            with self.assertRaises(LugosError) as down:
                await connect_mcp(url=URL, transport=unreachable)
            self.assertEqual(down.exception.code, "mcp_unavailable")
            self.assertGreater(unreachable.attempts, 0)

            # Nothing reaches the network but through the caller's transport.
            self.assertEqual(len(SUITE_DENIAL.attempts), attempts)
        finally:
            sys.modules.update(saved)
