# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The scored agent keeps the run-handle protocol of every agent (ADR 0028), run_consumed included.

The shared contract of `lugos.testing`, run against `scored_agent` with a scorer and every run
sampled. The reference file, newer than the spec pin, is ported at the next pin move
(lugos-9tm.16).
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
    """run_handle_contract against scored_agent."""

    async def test_contract(self) -> None:
        """the scored agent keeps the run-handle contract"""
        for case in run_handle_contract(_scored):
            with self.subTest(case.name):
                await case.run()
