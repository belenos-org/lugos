# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The audited agent keeps the run-handle protocol of every agent (ADR 0028).

The shared contract of `lugos.testing`, run against `audited_agent` with a sink that accepts every
entry. The reference file, newer than the spec pin, is ported at the next pin move (lugos-9tm.16).
"""

from lugos.core import Agent
from lugos.governance import AuditEntry, AuditOptions, audited_agent
from lugos.testing import OfflineAsyncTestCase, WrappedAgent, fixed_clock, run_handle_contract


def _audited(agent: Agent) -> WrappedAgent:
    entries: list[AuditEntry] = []
    return audited_agent(agent, AuditOptions(sink=entries.append, clock=fixed_clock(0)))


class AuditedRunHandleContractTest(OfflineAsyncTestCase):
    """run_handle_contract against audited_agent."""

    async def test_contract(self) -> None:
        """the audited agent keeps the run-handle contract"""
        for case in run_handle_contract(_audited):
            with self.subTest(case.name):
                await case.run()
