# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A response cap in the caller's transport bounds what reaches the model.

services-rs-01 of the 11 December review, checked in Python: `lugos-mcp` reads each response whole
and sets no size cap of its own (ADR 0010, section 2); the README tells the caller to cap responses
in the `HttpTransport` it passes. A transport whose body fails past its cap keeps a large tool
result out of the next model call, which gets a short `tool_failed` instead.
"""

import json
from collections.abc import AsyncIterator

from lugos.core import AbortSignal, HttpRequest, HttpResponse, HttpTransport, JsonValue
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase

from ..support.runs import call_turn, scripted_agent, text_turn, tool_results_in
from ..support.server import McpServer, answering, tool

URL = "http://library.test/mcp"
CAP = 64 * 1024


async def capped(body: AsyncIterator[bytes], cap: int) -> AsyncIterator[bytes]:
    """Yield `body`, raising once more than `cap` bytes came through."""
    read = 0
    async for chunk in body:
        read += len(chunk)
        if read > cap:
            raise ValueError(f"response over {cap} bytes")
        yield chunk


class Capped:
    """The caller's transport: `inner`, whose response bodies fail once they pass `cap` bytes."""

    def __init__(self, inner: HttpTransport, cap: int) -> None:
        """Wrap `inner`."""
        self.inner, self.cap = inner, cap

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Send through `inner`, capping the body."""
        response = await self.inner.send(request, signal)
        body = capped(response.body, self.cap)
        return HttpResponse(status=response.status, headers=response.headers, body=body)


async def read_through(cap: int | None) -> tuple[JsonValue, int]:
    """Return the tool result the model receives when `read` answers 1 MiB, and its size."""
    server = McpServer("library", [tool("read")], call=answering("a" * 1024 * 1024))
    transport: HttpTransport = server if cap is None else Capped(server, cap)
    connection = await connect_mcp(url=URL, transport=transport)
    agent, model = scripted_agent(
        connection.tools, [call_turn(("read", {})), text_turn("Too long.")], max_steps=2
    )
    await agent.run("Read it.").result
    await connection.close()
    results = tool_results_in(model.requests[1])
    assert len(results) == 1, results
    return results[0], len(json.dumps(results[0]))


class ResponseCapTest(OfflineAsyncTestCase):
    """A response cap in the caller's transport."""

    async def test_a_transport_cap_bounds_what_reaches_the_model(self) -> None:
        """given a tool answering 1 MiB, when the caller's transport passes it whole, then the
        model's next request carries it; when the transport caps bodies at 64 KiB, then the model
        receives a tool_failed error and its next request stays under the cap
        """
        whole, size = await read_through(None)
        self.assertEqual(whole["kind"] if isinstance(whole, dict) else None, "value")
        self.assertGreater(size, 1024 * 1024)

        failed, size = await read_through(CAP)
        assert isinstance(failed, dict)
        output = failed["output"]
        code = output.get("code") if isinstance(output, dict) else None
        self.assertEqual((failed["kind"], code), ("error", "tool_failed"))
        self.assertLess(size, CAP)
