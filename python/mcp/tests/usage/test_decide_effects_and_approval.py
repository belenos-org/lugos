# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/usage/decide-effects-and-approval.test.ts
"""Task: decide what a server's tools may do: their effects, which wait for approval, which are
kept.

The README's complete program pins one effect with `effects` and gates the others with
`needs_approval`; this file shows the whole table of annotations and the `trust` option.
"""

import dataclasses
from collections.abc import Callable, Mapping, Sequence
from typing import Never

from lugos.core import Effect, JsonValue, LugosConfigError, Tool
from lugos.mcp import McpToolInfo, connect_mcp
from lugos.testing import OfflineAsyncTestCase

from ..support.server import McpServer, tool

URL = "http://ops.test/mcp"
NAMES = ["ro", "ro_idem", "closed", "closed_idem", "open", "open_idem", "bare"]
ANNOTATIONS: dict[str, dict[str, JsonValue]] = {
    "ro": {"readOnlyHint": True},
    "ro_idem": {"readOnlyHint": True, "idempotentHint": True},
    "closed": {"readOnlyHint": False, "openWorldHint": False},
    "closed_idem": {"openWorldHint": False, "idempotentHint": True},
    "open": {"title": "Open", "openWorldHint": True, "destructiveHint": False},
    "open_idem": {"idempotentHint": True},
}


def ops() -> McpServer:
    """Return a server declaring each combination of annotations, and one tool without any."""
    listed = [
        tool(name, f"The {name} tool.", annotations=annotations)
        for name, annotations in ANNOTATIONS.items()
    ]
    return McpServer("ops", [*listed, tool("bare", "No annotations.", title="Bare")])


def effects(tools: Sequence[Tool[Never]]) -> list[tuple[str, str, object]]:
    """Return each tool as (name, effect, idempotent), `-` when not idempotent."""
    return [(tool.name, tool.effect, tool.idempotent or "-") for tool in tools]


async def listed(
    *,
    prefix: str = "",
    include: Callable[[McpToolInfo], bool] | None = None,
    trust: bool | Callable[[McpToolInfo], bool] = False,
    effects: Mapping[str, Effect] | None = None,
    needs_approval: Callable[[McpToolInfo], bool] | None = None,
) -> Sequence[Tool[Never]]:
    """Return the tools of a connection to `ops()` with these options."""
    connection = await connect_mcp(
        url=URL,
        transport=ops(),
        prefix=prefix,
        include=include,
        trust=trust,
        effects=effects,
        needs_approval=needs_approval,
    )
    await connection.close()
    return connection.tools


# What the server declares about each tool, as include, trust and needs_approval receive it:
# the MCP name, without the prefix, and the annotations (empty when there are none).
DECLARED = [
    *(
        McpToolInfo(name=name, description=f"The {name} tool.", annotations=annotations)
        for name, annotations in ANNOTATIONS.items()
    ),
    McpToolInfo(name="bare", title="Bare", description="No annotations.", annotations={}),
]


class DecideEffectsAndApprovalTest(OfflineAsyncTestCase):
    """decide what a server’s tools may do."""  # noqa: RUF002 (the reference's apostrophe)

    async def test_effects(self) -> None:
        """FR-MCP2: given a server declaring each combination of annotations, when connectMcp
        lists it with each trust, effects and needsApproval, then untrusted tools are external,
        trusted ones follow their hints, effects wins, an unknown effects key is refused, and
        hooks see McpToolInfo without the prefix
        """
        # trust defaults to False: whatever the server claims, its tools are external.
        untrusted = [(name, "external", "-") for name in NAMES]
        self.assertEqual(effects(await listed()), untrusted)
        self.assertEqual(effects(await listed(trust=False)), untrusted)

        # A trusted server's hints decide: readOnlyHint gives read, openWorldHint False gives
        # write, and idempotentHint makes a tool that is not read-only idempotent.
        self.assertEqual(
            effects(await listed(trust=True)),
            [
                ("ro", "read", "-"),
                ("ro_idem", "read", "-"),
                ("closed", "write", "-"),
                ("closed_idem", "write", True),
                ("open", "external", "-"),
                ("open_idem", "external", True),
                ("bare", "external", "-"),
            ],
        )

        # A predicate trusts some tools only; with a prefix, it still sees the server's names.
        trust_saw: list[McpToolInfo] = []

        def closed_only(info: McpToolInfo) -> bool:
            trust_saw.append(info)
            return info.name.startswith("closed")

        self.assertEqual(
            effects(await listed(prefix="ops_", trust=closed_only)),
            [
                ("ops_ro", "external", "-"),
                ("ops_ro_idem", "external", "-"),
                ("ops_closed", "write", "-"),
                ("ops_closed_idem", "write", True),
                ("ops_open", "external", "-"),
                ("ops_open_idem", "external", "-"),
                ("ops_bare", "external", "-"),
            ],
        )
        self.assertEqual(trust_saw, DECLARED)

        # effects pins a tool you know, by its MCP name, whatever the trust and the prefix.
        for trust in (True, False):
            pinned = await listed(
                trust=trust, prefix="ops_", effects={"ro": "external", "bare": "read"}
            )
            self.assertEqual(
                [entry for entry in effects(pinned) if entry[0] in ("ops_ro", "ops_bare")],
                [("ops_ro", "external", "-"), ("ops_bare", "read", "-")],
            )
        with self.assertRaisesRegex(LugosConfigError, "nope"):
            await listed(effects={"nope": "read"})

        # lugos sets no approval policy: needs_approval is yours, by the server's names or by
        # its declarations.
        approval_saw: list[McpToolInfo] = []

        def gate(info: McpToolInfo) -> bool:
            approval_saw.append(info)
            return info.name != "ro" and info.annotations.get("destructiveHint") is not False

        gated = await listed(prefix="ops_", needs_approval=gate)
        self.assertEqual(approval_saw, DECLARED)
        self.assertEqual(
            [(tool.name, tool.needs_approval) for tool in gated],
            [(f"ops_{name}", name not in ("ro", "open")) for name in NAMES],
        )
        self.assertTrue(all(tool.needs_approval is False for tool in await listed()))

        # include keeps the tools you want; it sees every listed tool, without the prefix.
        include_saw: list[McpToolInfo] = []

        def not_bare(info: McpToolInfo) -> bool:
            include_saw.append(info)
            return info.name != "bare"

        kept = await listed(prefix="ops_", include=not_bare)
        self.assertEqual(include_saw, DECLARED)
        self.assertEqual([tool.name for tool in kept], [f"ops_{n}" for n in NAMES if n != "bare"])
        # An effects key names a listed tool, even one that include drops: it is accepted.
        dropped = await listed(include=lambda info: info.name != "bare", effects={"bare": "read"})
        self.assertNotIn("bare", [tool.name for tool in dropped])

    def test_info_type(self) -> None:
        """given the McpToolInfo type, when an option reads it, then the name is a string and the
        annotations are always present, possibly empty
        """
        fields = {field.name: field for field in dataclasses.fields(McpToolInfo)}
        self.assertEqual(list(fields), ["name", "title", "description", "annotations"])
        info = McpToolInfo(name="wipe")
        self.assertEqual((info.name, info.title, info.description), ("wipe", None, None))
        self.assertEqual(info.annotations, {})
        self.assertIsNone(info.annotations.get("destructiveHint"))
        with self.assertRaises(dataclasses.FrozenInstanceError):
            setattr(info, "name", "other")  # noqa: B010 (frozen: refused at run time too)
