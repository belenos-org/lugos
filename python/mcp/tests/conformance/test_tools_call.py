# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/conformance/tools-call.test.ts
"""FR-CF2: the `tools_call` and `request-metadata` client scenarios, ported in process.

Each scenario's server lists the tools the official server SDK listed, behind the transport given
to `connect_mcp`, and every asserted check of the fixture is evaluated on the requests it received.
"""

from lugos.core import HttpResponse, JsonValue
from lugos.testing import OfflineAsyncTestCase

from ..support.exchanges import scenario
from ..support.live import failed_on, run_scenario, summary_of
from ..support.server import Recorded, Retry, json_response, text_result


def add_numbers(name: str, args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
    """Return the `tools_call` mock's answer: the sum, as text."""
    if name != "add_numbers":
        raise ValueError(f"Unknown tool: {name}")
    a, b = args.get("a"), args.get("b")
    assert isinstance(a, (int, float)) and isinstance(b, (int, float))
    return text_result(f"The sum of {a} and {b} is {a + b}")


def reject_first(recorded: Recorded, index: int) -> HttpResponse | None:
    """Return the `request-metadata` scenario's first answer, whatever the request: -32022.

    A hand-written wire answer: a server never rejects a version it supports.
    """
    if index > 0:
        return None
    requested = recorded.header("mcp-protocol-version") or ""
    error: JsonValue = {
        "code": -32022,
        "message": "Unsupported protocol version",
        "data": {"supported": ["2026-07-28"], "requested": requested},
    }
    return json_response({"jsonrpc": "2.0", "id": recorded.body.get("id"), "error": error}, 400)


class ToolsCallTest(OfflineAsyncTestCase):
    """ported conformance scenarios: tools_call and request-metadata."""

    async def test_tools_call(self) -> None:
        """FR-CF2: given the tools_call and request-metadata scenarios reproduced on the official
        server SDK, when connectMcp connects and a run calls a tool, then every check of both
        scenarios in the fixture holds on the recorded requests and results
        """
        tools = scenario("tools_call")
        server, _, result, model = await run_scenario(tools, add_numbers)
        self.assertEqual(failed_on(server, tools), [])
        self.assertEqual([summary_of(result, model)], tools["runs"])

        metadata = scenario("request-metadata")
        server, _, result, model = await run_scenario(metadata, add_numbers, wire=reject_first)
        self.assertEqual(failed_on(server, metadata), [])
        self.assertIn("tools/call", [recorded.method for recorded in server.requests[1:]])
        self.assertEqual([summary_of(result, model)], metadata["runs"])
