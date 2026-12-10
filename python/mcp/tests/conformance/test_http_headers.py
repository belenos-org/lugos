# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/conformance/http-headers.test.ts
"""FR-CF4: the SEP-2243 HTTP header client scenarios, ported in process.

Each scenario's tools are served verbatim behind the transport given to `connect_mcp`, and every
asserted check of the fixture is evaluated on the received requests' headers. The standard-headers
server answers over SSE, the others in JSON.
"""

import json

from lugos.testing import OfflineAsyncTestCase

from ..support.exchanges import scenario
from ..support.live import failed_on, run_scenario, summary_of
from ..support.server import answering

NEVER_SENT = (
    "initialize",
    "notifications/initialized",
    "resources/list",
    "resources/read",
    "prompts/list",
    "prompts/get",
)


class HttpHeadersTest(OfflineAsyncTestCase):
    """ported conformance scenarios: SEP-2243 HTTP headers."""

    async def test_headers(self) -> None:
        """FR-CF4: given the http-standard-headers, http-custom-headers and
        http-invalid-tool-headers scenarios reproduced on the official server SDK, when connectMcp
        connects and runs call the tools, then every check holds on the recorded raw requests’
        headers and the tools with invalid header declarations are not among the listed tools
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        standard = scenario("http-standard-headers")
        server, _, result, model = await run_scenario(
            standard, answering("Headers test completed"), sse=True
        )
        self.assertEqual(failed_on(server, standard), [])
        for recorded in server.requests:
            self.assertEqual(recorded.header("mcp-method"), recorded.method)
        for method in NEVER_SENT:
            self.assertEqual(server.calls(method), [], method)
        self.assertEqual([summary_of(result, model)], standard["runs"])

        custom = scenario("http-custom-headers")
        server, _, result, model = await run_scenario(
            custom, answering("Custom headers test completed")
        )
        self.assertEqual(failed_on(server, custom), [])
        script = custom["script"]
        assert isinstance(script, list) and isinstance(script[0], list)
        written = [
            json.loads(str(part["input"]))
            for part in script[0]
            if isinstance(part, dict) and "input" in part
        ]
        received = [recorded.params.get("arguments") for recorded in server.calls("tools/call")]
        self.assertEqual(received, written)
        self.assertEqual(str(result.stop_reason), "end")

        invalid = scenario("http-invalid-tool-headers")
        server, connection, result, model = await run_scenario(
            invalid, answering("Tool call received")
        )
        self.assertEqual(failed_on(server, invalid), [])
        self.assertEqual([tool.name for tool in connection.tools], ["valid_tool"])
        self.assertEqual([spec.name for spec in model.requests[0].tools], ["valid_tool"])
        self.assertEqual(str(result.stop_reason), "end")
