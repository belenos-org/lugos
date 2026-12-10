# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/keep-tool-names-apart.test.ts
"""Task: keep the names of a server's tools valid and apart from your own tools.

The README's failure cases show a dotted name refused, then dropped with `include`; this file
shows the other names lugos refuses, the prefix, and a name shadowing one of yours.
"""

from lugos.core import Budget, JsonValue, LugosConfigError, Tool, ToolContext, define_agent
from lugos.mcp import McpToolInfo, connect_mcp
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.server import McpServer, answering, tool

URL = "http://reports.test/mcp"


def without_dotted(info: McpToolInfo) -> bool:
    """Return whether a listed tool is kept: every one but `a.b`."""
    return info.name != "a.b"


class KeepToolNamesApartTest(OfflineAsyncTestCase):
    """keep tool names valid and apart."""

    async def test_names(self) -> None:
        """FR-MCP3: given a tool named a.b, a prefix making a name over 64 characters and a name
        listed twice, when connectMcp lists them, then each throws LugosConfigError naming the
        tool; a.b dropped by include and a 64-character name connect, and a clash with a local
        tool makes defineAgent throw
        """
        server = McpServer(
            "reports",
            [
                tool("a.b", "A name MCP allows and lugos does not."),
                tool("publish", "Publishes a report."),
            ],
            call=answering("published"),
        )

        # lugos never rewrites a name: a.b is refused, and the message names it.
        with self.assertRaisesRegex(LugosConfigError, r"a\.b"):
            await connect_mcp(url=URL, transport=server)

        # The check applies to prefix + name, so the prefix counts in the 64 characters.
        too_long = f"p{'x' * 57}_"  # 59 characters + publish = 66
        with self.assertRaisesRegex(LugosConfigError, f"{too_long}publish"):
            await connect_mcp(url=URL, transport=server, include=without_dotted, prefix=too_long)
        longest = f"p{'x' * 55}_"  # 57 characters + publish = 64
        fits = await connect_mcp(url=URL, transport=server, include=without_dotted, prefix=longest)
        self.assertEqual([tool.name for tool in fits.tools], [f"{longest}publish"])
        await fits.close()

        # A server that lists one name twice.
        twice = McpServer("twice", [tool("twice"), tool("twice")])
        with self.assertRaisesRegex(LugosConfigError, "twice"):
            await connect_mcp(url=URL, transport=twice)

        # Without a prefix, the server's publish would take the model's calls to your own
        # publish: define_agent refuses two tools with one name.
        connection = await connect_mcp(url=URL, transport=server, include=without_dotted)
        self.assertEqual([tool.name for tool in connection.tools], ["publish"])

        def publish(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            return "published"

        local = Tool[JsonValue](
            name="publish",
            description="Publishes locally.",
            input_schema={"type": "object"},
            effect="write",
            execute=publish,
        )
        with self.assertRaisesRegex(LugosConfigError, "publish"):
            define_agent(
                name="editor",
                model=fake_model([]),
                tools=[*connection.tools, local],
                budget=Budget(max_steps=1),
            )
        await connection.close()
