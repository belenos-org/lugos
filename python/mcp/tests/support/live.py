# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The ported conformance scenarios, run live against the hand-written server.

The reference reproduces each scenario on the official server SDK, from its vendored
`scenarios.ts`; here each scenario's server lists the tools the SDK listed, verbatim, as the
fixture recorded them, and the scenario's checks are evaluated on the requests it received.
"""

import json
from collections.abc import Sequence
from typing import Never
from urllib.parse import urlsplit

from lugos.core import JsonValue, RunResult, Tool
from lugos.mcp import McpConnection, connect_mcp
from lugos.testing import FakeModel

from .checks import Sent, failed_checks, verdicts_of
from .runs import scripted_agent, tool_results_in, turns_of
from .server import Handler, McpServer, Recorded, Wire

MCP_URL = "http://mcp.test/mcp"


def listed_tools(fixture: dict[str, JsonValue]) -> list[JsonValue]:
    """Return the tools the SDK server listed, from the fixture's tools/list answers."""
    exchanges = fixture["exchanges"]
    assert isinstance(exchanges, list)
    tools: list[JsonValue] = []
    for exchange in exchanges:
        assert isinstance(exchange, dict)
        request, response = exchange["request"], exchange["response"]
        assert isinstance(request, dict)
        if not isinstance(response, dict) or '"tools/list"' not in str(request["body"]):
            continue
        answer: JsonValue = json.loads(str(response["body"]))
        result = answer.get("result") if isinstance(answer, dict) else None
        listed = result.get("tools") if isinstance(result, dict) else None
        assert isinstance(listed, list)
        tools.extend(listed)
    return tools


def sent_from(recorded: Recorded) -> Sent:
    """Return a request the server received, as the checks read it."""
    return Sent(
        method=recorded.request.method,
        path=urlsplit(recorded.request.url).path,
        headers={k.lower(): v for k, v in recorded.request.headers.items()},
        body=recorded.body,
        params=recorded.params,
        answer=None,
    )


def failed_on(server: McpServer, fixture: dict[str, JsonValue]) -> list[str]:
    """Return the scenario's checks that fail on the requests `server` received."""
    name = fixture["scenario"]
    assert isinstance(name, str)
    sent = [sent_from(recorded) for recorded in server.requests]
    return failed_checks(fixture["checks"], verdicts_of(name, sent))


def summary_of(result: RunResult, model: FakeModel) -> JsonValue:
    """Return a run's stop reason and the tool results its model's second request received."""
    second = model.requests[1] if len(model.requests) > 1 else None
    stop = None if result.stop_reason is None else str(result.stop_reason)
    return {"stopReason": stop, "toolResults": tool_results_in(second)}


async def run_scenario(
    fixture: dict[str, JsonValue], call: Handler, wire: Wire | None = None, sse: bool = False
) -> tuple[McpServer, McpConnection, RunResult, FakeModel]:
    """Serve the scenario's tools, connect, run its scripted agent once, and close."""
    name = fixture["scenario"]
    assert isinstance(name, str)
    server = McpServer(name, listed_tools(fixture), call=call, wire=wire, sse=sse)
    connection = await connect_mcp(url=MCP_URL, transport=server)
    tools: Sequence[Tool[Never]] = connection.tools
    agent, model = scripted_agent(tools, turns_of(fixture["script"]))
    result = await agent.run("Use the tools.").result
    await connection.close()
    return server, connection, result, model
