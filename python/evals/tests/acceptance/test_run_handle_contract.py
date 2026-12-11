# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/run-handle-contract.test.ts
"""The scored agent keeps the run-handle protocol of every agent (ADR 0028), run_consumed included.

The shared contract of `lugos.testing`, run against `scored_agent` with a scorer and every run
sampled: every case as one test, as the reference registers them, and each case as a test of its
own.
"""

from collections.abc import Sequence

from lugos.core import UNSET, Agent
from lugos.evals import EvalCase, Feedback, Scored, ScorerInput, define_scorer, scored_agent
from lugos.testing import OfflineAsyncTestCase, WrappedAgent, fixed_clock, run_handle_contract


def _answered(run: ScorerInput[EvalCase]) -> Scored:
    return Scored(score=0 if run.result.output is UNSET else 1)


def _scored(agent: Agent) -> WrappedAgent:
    feedback: list[Feedback] = []

    def sink(records: Sequence[Feedback]) -> None:
        feedback.extend(records)

    answered = define_scorer(name="answered", score=_answered)
    return scored_agent(
        agent, scorers=[answered], sample=lambda run: True, sink=sink, clock=fixed_clock(0)
    )


class ScoredRunHandleContractTest(OfflineAsyncTestCase):
    """the scored agent keeps the run-handle contract."""

    async def run_case(self, prefix: str) -> None:
        """Run the case whose name starts with `prefix` against scored_agent."""
        named = [case for case in run_handle_contract(_scored) if case.name.startswith(prefix)]
        self.assertEqual(len(named), 1, prefix)
        await named[0].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        for case in run_handle_contract(_scored):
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
