# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The traced agent keeps the run-handle protocol of every agent (ADR 0028).

The shared contract of `lugos.testing`, run against `traced_agent` with a tracer and a meter. The
reference file, newer than the spec pin, is ported at the next pin move (lugos-9tm.16).
"""

from lugos.core import Agent
from lugos.otel import traced_agent
from lugos.testing import OfflineAsyncTestCase, WrappedAgent, fixed_clock, run_handle_contract

from ..support.recording import RecordingMeter, RecordingTracer


def _traced(agent: Agent) -> WrappedAgent:
    return traced_agent(
        agent, tracer=RecordingTracer(), meter=RecordingMeter(), clock=fixed_clock(0, 1)
    )


class TracedRunHandleContractTest(OfflineAsyncTestCase):
    """run_handle_contract against traced_agent."""

    async def test_contract(self) -> None:
        """the traced agent keeps the run-handle contract"""
        for case in run_handle_contract(_traced):
            with self.subTest(case.name):
                await case.run()
