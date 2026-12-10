# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The seven applicable MCP scenarios, replayed through a fake transport (FR-PRO13).

Each fixture holds the exchanges the reference had with the official server SDK; Python replays
the server's answers and must send the reference's requests, list the same tools, give each run's
model the same tool results, and pass every check of the scenario.
"""

from lugos.testing import OfflineAsyncTestCase, deny_network

from ..support.scenarios import NAMES, replay_scenario


class ScenariosTest(OfflineAsyncTestCase):
    """The shared MCP scenarios, replayed."""

    async def test_scenarios(self) -> None:
        """FR-PRO13: given the seven applicable MCP scenarios as shared exchanges, replayed through
        a fake HttpTransport under deny_network(), when connect_mcp connects and a run's tool calls
        run, then every request equals the reference's, every check of the scenario holds, no
        request reaches the $ref URL, and nothing leaves but through the transport
        """
        for name in NAMES:
            with self.subTest(name):
                denial = deny_network()
                try:
                    replayed = await replay_scenario(name)
                finally:
                    denial.restore()
                self.assertEqual(replayed.replay.sent, replayed.recorded())
                self.assertEqual(replayed.failed_checks(), [])
                self.assertEqual(replayed.listed(), replayed.fixture["listed"])
                self.assertEqual(replayed.summaries(), replayed.fixture["runs"])
                self.assertEqual(denial.attempts, ())
