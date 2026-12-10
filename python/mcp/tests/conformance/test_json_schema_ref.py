# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/conformance/json-schema-ref.test.ts
"""FR-CF5: the `json-schema-ref-no-deref` client scenario, ported in process.

The server lists a tool whose `inputSchema` refers to a canary URL on its own origin; neither the
transport nor any network API is asked for it, and the model sees the `$ref` unchanged.
"""

from urllib.parse import urlsplit

from lugos.core import HttpResponse, JsonValue
from lugos.testing import OfflineAsyncTestCase, deny_network

from ..support.checks import CANARY_PATH
from ..support.exchanges import scenario
from ..support.live import MCP_URL, failed_on, listed_tools, run_scenario, summary_of
from ..support.server import Recorded, Retry, json_response, text_result

CANARY_DOCUMENT: JsonValue = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {"displayName": {"type": "string"}},
}


def canary(recorded: Recorded, _index: int) -> HttpResponse | None:
    """Return a hand-written wire answer: the canary the scenario serves."""
    return (
        json_response(CANARY_DOCUMENT)
        if urlsplit(recorded.request.url).path == CANARY_PATH
        else None
    )


def lookup(_name: str, _args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
    """Return the scenario's tool: the user found."""
    return text_result("user u-1")


class JsonSchemaRefTest(OfflineAsyncTestCase):
    """ported conformance scenarios: json-schema-ref-no-deref."""

    async def test_ref_kept(self) -> None:
        """FR-CF5: given the json-schema-ref-no-deref scenario, a tool whose inputSchema holds a
        $ref to a URL, when connectMcp lists it and a run’s model receives and calls it, then the
        model’s tool definition holds the $ref unchanged and no request is made to its URL, as the
        recorded requests and denyNetwork show
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        fixture = scenario("json-schema-ref-no-deref")
        (listed,) = listed_tools(fixture)
        assert isinstance(listed, dict)
        denial = deny_network()
        try:
            server, connection, result, model = await run_scenario(fixture, lookup, wire=canary)
        finally:
            denial.restore()
        self.assertEqual(failed_on(server, fixture), [])
        self.assertTrue(all(recorded.request.url == MCP_URL for recorded in server.requests))
        self.assertEqual(denial.attempts, ())
        self.assertEqual([tool.input_schema for tool in connection.tools], [listed["inputSchema"]])
        (spec,) = model.requests[0].tools
        self.assertEqual(
            (spec.name, spec.description, spec.input_schema),
            (listed["name"], listed["description"], listed["inputSchema"]),
        )
        self.assertEqual([summary_of(result, model)], fixture["runs"])
