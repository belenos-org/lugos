# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/check-an-agent-wrapper-with-the-run-handle-contract.test.ts
"""Task: check an agent wrapper you wrote, such as one that counts or logs runs, with the contract.

A wrapper takes an agent and returns an object that runs like one; its run handle must keep the
protocol of every run: one consumer, `result` alone runs the run, closing the iteration early
(`aclose()`) aborts it, and the caller's signal and options reach the inner run. `traced_agent`,
`audited_agent` and `scored_agent` pass the same cases.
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


STARTED: list[str] = []


def counted(agent: Agent) -> WrappedAgent:
    """Count the runs each agent starts, in `STARTED`."""
    return Counted(agent, STARTED)


class EachCaseAsATest(OfflineAsyncTestCase):
    """given a wrapper that counts runs, when each contract case is registered as a test, then
    each passes
    """

    async def run_case(self, prefix: str) -> None:
        """Run the case whose name starts with `prefix` against the counting wrapper."""
        named = [case for case in run_handle_contract(counted) if case.name.startswith(prefix)]
        self.assertEqual(len(named), 1, prefix)
        await named[0].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        for case in run_handle_contract(counted):
            with self.subTest(case.name):
                await case.run()

    async def test_result_only(self) -> None:
        """reading only result runs the run and gives the inner run's result"""
        await self.run_case("reading only result")

    async def test_events(self) -> None:
        """iterating yields the inner run's events unchanged, then result gives its result"""
        await self.run_case("iterating yields")

    async def test_consumed(self) -> None:
        """a second iteration, or one after result was read, throws LugosError run_consumed"""
        await self.run_case("a second iteration")

    async def test_result_while_iterating(self) -> None:
        """result read while iterating resolves once the iteration ends, every event to the
        iterator
        """
        await self.run_case("result read while iterating")

    async def test_break_before(self) -> None:
        """breaking out before result is read aborts the model call, and the run ends aborted"""
        await self.run_case("breaking out before")

    async def test_break_after(self) -> None:
        """breaking out after result was read leaves the run to end, and result gives its end"""
        await self.run_case("breaking out after")

    async def test_caller_signal(self) -> None:
        """the caller's signal reaches the model call: aborting it ends the run aborted"""
        await self.run_case("the caller's signal")

    async def test_options(self) -> None:
        """run options reach the inner run: a per-run model replaces the agent model"""
        await self.run_case("run options")


class CheckAnAgentWrapperTest(OfflineAsyncTestCase):
    """check an agent wrapper with the run-handle contract."""

    async def test_counted(self) -> None:
        """given a wrapper that hands back the inner handle, when the contract runs, then every
        case passes and the wrapper counted its runs
        """
        STARTED.clear()
        self.assertEqual(await failing(run_handle_contract(counted)), [])
        self.assertIn("contract", STARTED)

    async def test_broken_wrapper(self) -> None:
        """given a wrapper that re-yields the events through a generator of its own, when the
        contract runs, then the cases it breaks fail with the rule they name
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
