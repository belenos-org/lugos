# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""A response cap in the caller's transport bounds what reaches the model.

services-rs-01 of the 11 December review, checked in Python: `lugos-a2a` reads each response whole
and sets no size cap of its own; the README tells the caller to cap responses in the
`HttpTransport` it passes. A transport whose body fails past its cap keeps a large reply out of the
next model call, which gets a short `tool_failed` instead.
"""

import json
from collections.abc import AsyncIterator

from lugos.a2a import connect_a2a
from lugos.core import AbortSignal, HttpRequest, HttpResponse, ToolResult, tool_result_to_json
from lugos.testing import OfflineAsyncTestCase

from ..support.runs import call_turn, scripted_agent, text_turn, tool_results_in
from ..support.server import JsonObject, respond

CAP = 64 * 1024


async def capped(body: AsyncIterator[bytes], cap: int) -> AsyncIterator[bytes]:
    """Yield `body`, raising once more than `cap` bytes came through."""
    read = 0
    async for chunk in body:
        read += len(chunk)
        if read > cap:
            raise ValueError(f"response over {cap} bytes")
        yield chunk


class Verbose:
    """A remote agent answering every message with 1 MiB of text.

    With `cap`, the caller's transport ends each response body with an error past that many bytes.
    """

    def __init__(self, cap: int | None) -> None:
        """Keep the cap."""
        self.cap = cap

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Answer the card, or a message with a 1 MiB reply."""
        if request.method == "GET":
            interface: JsonObject = {
                "url": "http://notes.test/a2a",
                "protocolBinding": "JSONRPC",
                "protocolVersion": "1.0",
            }
            response = respond(200, {"name": "notes", "supportedInterfaces": [interface]})
        else:
            sent = json.loads(request.body)
            text = "a" * 1024 * 1024
            message: JsonObject = {
                "messageId": "r1",
                "role": "ROLE_AGENT",
                "parts": [{"text": text}],
            }
            reply: JsonObject = {"jsonrpc": "2.0", "id": sent["id"], "result": {"message": message}}
            response = respond(200, reply)
        if self.cap is None:
            return response
        body = capped(response.body, self.cap)
        return HttpResponse(status=response.status, headers=response.headers, body=body)


async def ask(cap: int | None) -> tuple[ToolResult, int]:
    """Return the tool result the model receives through a transport capped at `cap`, sized."""
    connection = await connect_a2a(url="http://notes.test", transport=Verbose(cap))
    scripted = scripted_agent(
        [connection.tool], [call_turn("notes", "All notes."), text_turn("Too long.")]
    )
    await scripted.agent.run("Read my notes.").result
    results = tool_results_in(scripted.model.requests, 1)
    assert len(results) == 1, results
    return results[0], len(json.dumps(tool_result_to_json(results[0])))


class ResponseCapTest(OfflineAsyncTestCase):
    """A response cap in the caller's transport."""

    async def test_a_transport_cap_bounds_what_reaches_the_model(self) -> None:
        """given a remote agent answering 1 MiB, when the caller's transport passes it whole, then
        the model's next request carries it; when the transport caps bodies at 64 KiB, then the
        model receives a tool_failed error and its next request stays under the cap
        """
        whole, size = await ask(None)
        self.assertEqual(whole.kind, "value")
        self.assertGreater(size, 1024 * 1024)

        failed, size = await ask(CAP)
        output = failed.output
        code = output.get("code") if isinstance(output, dict) else None
        self.assertEqual((failed.kind, code), ("error", "tool_failed"))
        self.assertLess(size, CAP)
