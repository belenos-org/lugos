# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""FR-PRO21: the tools connect_mcp lists, and what a run's tool calls do with them.

Trust, `effects`, `include`, `prefix`, names and pagination (ADR 0010, sections 2 and 3): a hint
relaxes a safeguard only when the server is trusted, `effects` wins, names are never rewritten.
"""

from collections.abc import Sequence
from dataclasses import replace

from lugos.core import Interrupted, JsonValue, LugosConfigError, Tool, ToolResultReported
from lugos.mcp import McpToolInfo, connect_mcp
from lugos.testing import OfflineAsyncTestCase

from ..support.runs import call_turn, scripted_agent, text_turn
from ..support.server import McpServer, Retry, text_result, tool

URL = "http://catalogue.test/mcp"


def catalogue() -> McpServer:
    """Return a server listing four tools in two pages: two read-only, one dotted, one bare."""
    listed = [
        tool("lookup", "Looks up an item.", annotations={"readOnlyHint": True}),
        tool("count", "Counts items.", annotations={"readOnlyHint": True}),
        tool("a.b", "A name lugos refuses."),
        tool("restock", "Restocks an item."),
    ]

    def answer(name: str, _args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
        return text_result(f"{name} done")

    return McpServer("catalogue", listed, call=answer, page_size=2)


def not_dotted(info: McpToolInfo) -> bool:
    """Return whether a tool is kept: every one but `a.b`."""
    return info.name != "a.b"


def gated(tools: Sequence[Tool[JsonValue]]) -> list[Tool[JsonValue]]:
    """Return `tools` under the caller's policy: every tool call but a read waits for approval.

    lugos sets no approval policy (the reference's usage test `decide-effects-and-approval`): this
    one reads only the effect the trust rule gave, so the trust rule decides what reaches approval.
    """
    return [replace(tool, needs_approval=tool.effect != "read") for tool in tools]


class ListingTest(OfflineAsyncTestCase):
    """The tools connect_mcp lists."""

    async def test_listing(self) -> None:
        """FR-PRO21: given listed MCP tools (one with readOnlyHint from a trusted server, the same
        untrusted, one with effects naming it, one dropped by include), a prefix, two names that
        collide after the prefix and a tools/list answer in two pages, when connect_mcp lists
        them and a run's tool calls run, then the trusted hint gives read, effects overrides
        whatever the trust, the untrusted hint stays external and its tool call reaches approval,
        the dropped tool is absent and unchecked, every name carries the prefix unrewritten, the
        collision is LugosConfigError, and both pages are listed once
        """
        # Allowed: a trusted server's readOnlyHint gives read; both pages listed, once each.
        server = catalogue()
        trusted = await connect_mcp(
            url=URL, transport=server, trust=True, include=not_dotted, prefix="shop_"
        )
        self.assertEqual(
            [(tool.name, tool.effect) for tool in trusted.tools],
            [("shop_lookup", "read"), ("shop_count", "read"), ("shop_restock", "external")],
        )
        self.assertEqual(len(server.calls("tools/list")), 2)
        agent, _ = scripted_agent(
            gated(trusted.tools), [call_turn(("shop_lookup", {})), text_turn("Ok.")]
        )
        results = [e.result async for e in agent.run("Go.") if isinstance(e, ToolResultReported)]
        self.assertEqual([r.output for r in results], [[{"type": "text", "text": "lookup done"}]])
        # The server's name, never the prefixed one, goes out.
        self.assertEqual([c.params["name"] for c in server.calls("tools/call")], ["lookup"])

        # Refused: untrusted, the hint stays external, and under the same policy its tool call
        # waits for approval.
        server = catalogue()
        untrusted = await connect_mcp(url=URL, transport=server, include=not_dotted)
        agent, _ = scripted_agent(
            gated(untrusted.tools), [call_turn(("lookup", {})), text_turn("Ok.")]
        )
        events = [event async for event in agent.run("Go.")]
        interrupts = [event for event in events if isinstance(event, Interrupted)]
        self.assertEqual([i.request.effect for i in interrupts], ["external"])
        self.assertEqual(server.calls("tools/call"), [])
        self.assertEqual([tool.effect for tool in untrusted.tools], ["external"] * 3)

        # effects overrides whatever the trust.
        for trust in (True, False):
            pinned = await connect_mcp(
                url=URL,
                transport=catalogue(),
                trust=trust,
                include=not_dotted,
                effects={"lookup": "write", "restock": "read"},
            )
            self.assertEqual(
                [(tool.name, tool.effect) for tool in pinned.tools],
                [
                    ("lookup", "write"),
                    ("count", "read" if trust else "external"),
                    ("restock", "read"),
                ],
            )

        # The dropped tool is absent and its name unchecked; without include it is refused.
        self.assertNotIn("a.b", [tool.name for tool in untrusted.tools])
        with self.assertRaisesRegex(LugosConfigError, r"a\.b"):
            await connect_mcp(url=URL, transport=catalogue())

        # Two names that collide after the prefix: refused, not renamed.
        twice = McpServer("twice", [tool("stock"), tool("other"), tool("stock")], page_size=2)
        with self.assertRaisesRegex(LugosConfigError, "shop_stock"):
            await connect_mcp(url=URL, transport=twice, prefix="shop_")
