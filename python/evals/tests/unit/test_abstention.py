# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""abstained_correctly on recorded runs.

The reference shows it through golden sets (score-abstention.test.ts), which come with the
golden-set runner (T20c2); this file scores the same outcomes one run at a time.
"""

from lugos.core import AgentEvent, RunFinished, RunStarted, result_from_events
from lugos.evals import EvalCase, NotScored, Scored, ScoredRun, ScorerInput, abstained_correctly
from lugos.testing import OfflineAsyncTestCase

ABSTENTION = "I do not know."


def abstained(run: ScoredRun) -> bool:
    """Whether the run gave the application's refusal text."""
    return run.result.output == ABSTENTION


def run_of(case: EvalCase, reply: str) -> ScorerInput[EvalCase]:
    """Return a recorded run of `case` that replied `reply`."""
    events: list[AgentEvent] = [
        RunStarted(run_id="run-1", agent="help-desk"),
        RunFinished(stop_reason="end", output=reply),
    ]
    return ScorerInput(case=case, events=events, result=result_from_events(events))


class AbstentionTest(OfflineAsyncTestCase):
    """Abstaining exactly when a case says so."""

    async def test_abstention(self) -> None:
        """given cases labelled to abstain or answer and an unlabelled case, when
        abstained_correctly scores their runs, then matching cases score 1, others 0 and the
        unlabelled case is not scored
        """
        scorer = abstained_correctly(abstained=abstained)
        runs = [
            (EvalCase(id="abstains-rightly", should_abstain=True), ABSTENTION),
            (EvalCase(id="answers-rightly", should_abstain=False), "Within 14 days."),
            (EvalCase(id="answers-wrongly", should_abstain=True), "The cat is grey."),
            (EvalCase(id="abstains-wrongly", should_abstain=False), ABSTENTION),
            (EvalCase(id="unlabelled"), "Within 14 days."),
        ]

        scores = [await scorer.score(run_of(case, reply)) for case, reply in runs]

        self.assertEqual(scorer.name, "abstainedCorrectly")
        self.assertEqual(
            scores,
            [
                Scored(score=1),
                Scored(score=1),
                Scored(score=0),
                Scored(score=0),
                NotScored(not_scored="case unlabelled has no shouldAbstain label"),
            ],
        )
