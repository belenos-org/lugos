# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/acceptance/import.test.ts
"""Importing the package, and the caller's effect and approval (ADR 0011, sections 6 and 7).

FR-A2A11, with lugos.a2a imported again. Python's counterparts of the reference's globals, timers
and fetch are the builtins, threads, tasks, the event loop's timers and the network modules; the
suite-wide denial is the reference's `denyNetwork`.
"""

import asyncio
import builtins
import importlib
import sys
import threading
from unittest import mock

import lugos.a2a
from lugos.core import JsonValue, RunResult, Tool
from lugos.testing import OfflineAsyncTestCase

from .. import SUITE_DENIAL
from ..support.executor import TckExecutor
from ..support.runs import call_turn, scripted_agent, text_turn
from ..support.server import AGENT_URL, a2a_server, agent_card
from ..support.transport import TestTransport

NETWORK = ("socket", "ssl", "http.client", "http.server", "urllib.request", "asyncio.streams")
"""The modules a network call would load; the package itself reads URLs with `urllib.parse`."""


def is_network(module: str) -> bool:
    """Tell whether `module` is one of the network modules or inside one."""
    return any(module == name or module.startswith(f"{name}.") for name in NETWORK)


class ImportTest(OfflineAsyncTestCase):
    """importing lugos.a2a."""

    async def test_import(self) -> None:
        """FR-A2A11: given a fresh module scope, the suite-wide denyNetwork, a connection with
        effect: read, and one with needsApproval: true, when @lugos/a2a is imported, connectA2a
        is called and runs call each tool, then the import adds no globalThis key, starts no
        timer and calls no fetch; denyNetwork records 0 attempts across connection and runs
        (the only fetch called is the caller’s); effect: read gives a read tool and
        needsApproval: true makes the first tool call interrupt for approval before any
        SendMessage
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        names = set(vars(builtins))
        modules = set(sys.modules)
        threads = threading.active_count()
        tasks = asyncio.all_tasks()
        loop = asyncio.get_running_loop()
        with (
            mock.patch.object(loop, "call_later", wraps=loop.call_later) as later,
            mock.patch.object(loop, "call_at", wraps=loop.call_at) as at,
        ):
            imported = importlib.reload(lugos.a2a)
            self.assertEqual(set(vars(builtins)), names)
            self.assertEqual(
                {name for name in set(sys.modules) - modules if is_network(name)}, set()
            )
            self.assertEqual(threading.active_count(), threads)
            self.assertEqual(asyncio.all_tasks(), tasks)
            later.assert_not_called()
            at.assert_not_called()

        attempts = len(SUITE_DENIAL.attempts)
        wire = TestTransport(a2a_server(agent_card(), TckExecutor()))

        async def run(tool: Tool[JsonValue]) -> RunResult:
            script = [call_turn("weather", "tck-complete-task weather"), text_turn("Done.")]
            return await scripted_agent([tool], script).agent.run("Ask the remote agent.").result

        reading = await imported.connect_a2a(
            url=AGENT_URL, transport=wire, name="weather", effect="read"
        )
        self.assertEqual(reading.tool.effect, "read")
        self.assertEqual((await run(reading.tool)).stop_reason, "end")
        sent = len(wire.requests)

        gated = await imported.connect_a2a(
            url=AGENT_URL, transport=wire, name="weather", needs_approval=True
        )
        self.assertEqual(gated.tool.effect, "external")
        asked = await run(gated.tool)
        self.assertEqual(asked.stop_reason, "interrupted")
        approvals = asked.state.approvals if asked.state is not None else ()
        self.assertEqual(
            [(r.call.name if r.call is not None else None, r.elicitation) for r in approvals],
            [("weather", None)],
        )
        # The gated connection read its card, and nothing else was sent.
        self.assertEqual([request.method for request in wire.requests[sent:]], ["GET"])
        self.assertEqual(SUITE_DENIAL.attempts[attempts:], ())
