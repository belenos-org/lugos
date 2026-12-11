# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Task: check an agent wrapper you wrote, such as one that counts or logs runs, with the contract.

A wrapper takes an agent and returns an object that runs like one; its run handle must keep the
protocol of every run: one consumer, `result` alone runs the run, closing the iteration early
(`aclose()`) aborts it, and the caller's signal and options reach the inner run. `traced_agent`,
`audited_agent` and `scored_agent` pass the same cases. The reference file, newer than the spec
pin, is ported at the next pin move (lugos-9tm.16).
"""

from collections.abc import AsyncGenerator, Sequence

from lugos.core import AbortSignal, Agent, AgentEvent, ModelPort, RunHandle
from lugos.testing import (
    AgentWrapper,
    ContractCase,
    OfflineAsyncTestCase,
    WrappedAgent,
    run_handle_contract,
)


class Counted:
    """Counts the runs it starts: it hands the inner run's handle back unchanged."""

    def __init__(self, agent: Agent, started: list[str]) -> None:
        """Wrap `agent`; each run started appends its name to `started`."""
        self._agent = agent
        self._started = started

    @property
    def name(self) -> str:
        """The inner agent's name."""
        return self._agent.name

    def run(
        self,
        input: str | None = None,
        *,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
    ) -> RunHandle:
        """Start a run of the inner agent with the same options."""
        self._started.append(self._agent.name)
        return self._agent.run(input, signal=signal, model=model)


class Logged(Counted):
    """Logs each event through a generator of its own; the bug: closing early aborts nothing."""

    def run(
        self,
        input: str | None = None,
        *,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
    ) -> RunHandle:
        """Start a run of the inner agent, logging its events."""
        inner = super().run(input, signal=signal, model=model)

        async def events() -> AsyncGenerator[AgentEvent, None]:
            async for event in inner:
                yield event

        return RunHandle(events(), lambda: None)


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Run every case and return the names of those that raised."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


class CheckAnAgentWrapperTest(OfflineAsyncTestCase):
    """Check an agent wrapper with the run-handle contract."""

    async def test_each_case_as_a_test(self) -> None:
        """given a wrapper that counts runs, when each contract case is registered as a test,
        then each passes
        """
        started: list[str] = []

        def counted(agent: Agent) -> WrappedAgent:
            return Counted(agent, started)

        for case in run_handle_contract(counted):
            with self.subTest(case.name):
                await case.run()
        self.assertIn("contract", started)

    async def test_broken_wrapper(self) -> None:
        """given a wrapper that re-yields the events through a generator of its own, when the
        contract runs, then the case it breaks fails with the rule it names
        """

        def logged(agent: Agent) -> WrappedAgent:
            return Logged(agent, [])

        wrap: AgentWrapper = logged
        cases = run_handle_contract(wrap)
        self.assertEqual(
            await failing(cases),
            ["breaking out before result is read aborts the model call, and the run ends aborted"],
        )
        broken = next(case for case in cases if case.name.startswith("breaking out before"))
        with self.assertRaisesRegex(AssertionError, "model signal aborted: expected True"):
            await broken.run()
