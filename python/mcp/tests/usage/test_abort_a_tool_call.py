# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/abort-a-tool-call.test.ts
"""Task: stop a run while a server's tool call is in flight."""

import asyncio

from lugos.core import (
    AbortController,
    AbortSignal,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    JsonValue,
    ToolCall,
    define_agent,
)
from lugos.mcp import connect_mcp
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.server import McpServer, Retry, tool


class AbortAToolCallTest(OfflineAsyncTestCase):
    """stop a run during a server’s tool call."""  # noqa: RUF002 (the reference's apostrophe)

    async def test_abort(self) -> None:
        """FR-MCP5: given a tool call in flight when the run’s signal aborts, when the run is
        aborted, then the tools/call request’s signal is aborted and the run ends aborted
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        in_flight = asyncio.Event()

        async def never(
            _name: str, _args: dict[str, JsonValue], _retry: Retry
        ) -> dict[str, JsonValue]:
            in_flight.set()
            await asyncio.Event().wait()  # never answers
            return {}

        server = McpServer("slow", [tool("slow", "Never answers.")], call=never)
        tool_calls: list[AbortSignal] = []

        class Recording:
            # Like a real transport, the server raises the signal's reason once the request aborts.
            async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
                if b'"tools/call"' in request.body:
                    tool_calls.append(signal)
                return await server.send(request, signal)

        connection = await connect_mcp(url="http://slow.test/mcp", transport=Recording())
        agent = define_agent(
            name="waiter",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="c1", name="slow", input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ]
                ]
            ),
            tools=connection.tools,
            budget=Budget(max_steps=2),
        )
        controller = AbortController()
        # Awaiting `result` starts the run; abort once the server holds the tool call.
        result = asyncio.ensure_future(agent.run("Wait.", signal=controller.signal).result)
        await in_flight.wait()
        controller.abort()

        self.assertEqual(str((await result).stop_reason), "aborted")
        self.assertEqual(len(tool_calls), 1)
        self.assertTrue(tool_calls[0].aborted)
        await connection.close()
