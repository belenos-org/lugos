# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/measure-a-flaky-agent-over-several-trials.test.ts
"""Task: run each case several times, because a model's answers vary.

Read how often each case passes, which cases are flaky, and the suite's pass@k and pass^k.
"""

from dataclasses import dataclass

from lugos.core import Budget, FinishPart, FinishReason, RunHandle, TextDeltaPart, define_agent
from lugos.evals import (
    EvalCase,
    Expected,
    Scored,
    SuiteStats,
    TrialScores,
    TrialStats,
    exact_match,
    run_golden_set,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


@dataclass(frozen=True, slots=True, kw_only=True)
class Question(EvalCase):
    """A case with the question asked."""

    input: str


CASES = [
    Question(
        id="refunds", input="When are refunds paid?", expected=Expected(output="Within 14 days.")
    ),
    Question(id="hours", input="When do you open?", expected=Expected(output="At 9.")),
]

# The scripted model answers right on some trials only: the variation a real model shows.
ANSWERS = {
    "refunds": ["Within 14 days.", "Within 14 days.", "Within 14 days.", "Within 14 days."],
    "hours": ["At 9.", "At 10.", "At 9.", "At 10."],
}


def run_case(case: Question, trial: int) -> RunHandle:
    """Each run gets a fresh agent: concurrent runs must not share one scripted model."""
    return define_agent(
        name="help-desk",
        model=fake_model(
            [
                [
                    TextDeltaPart(delta=ANSWERS[case.id][trial]),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ]
            ]
        ),
        budget=Budget(max_steps=1),
        clock=fixed_clock(0),
        ids=sequential_ids(f"{case.id}-{trial}-"),
    ).run(case.input)


class MeasureAFlakyAgentTest(OfflineAsyncTestCase):
    """Measure a flaky agent over several trials."""

    async def test_trials(self) -> None:
        """given 4 trials per case run 4 at a time, when runGoldenSet runs, then each case gets
        its trials and statistics, a flaky case is flagged, and the suite gives pass@k and pass^k
        """
        report = await run_golden_set(
            cases=CASES, run=run_case, scorers=[exact_match()], trials=4, concurrency=4
        )

        refunds, hours = report.results
        trials: tuple[TrialScores, ...] = hours.trials or ()
        self.assertEqual(
            [trial.scores["exactMatch"] for trial in trials],
            [Scored(score=1), Scored(score=0), Scored(score=1), Scored(score=0)],
        )
        stable: TrialStats = (refunds.stats or {})["exactMatch"]
        self.assertEqual(stable, TrialStats(n=4, passes=4, mean=1, variance=0, flaky=False))
        flaky = (hours.stats or {})["exactMatch"]
        self.assertEqual((flaky.passes, flaky.mean, flaky.flaky), (2, 0.5, True))
        # The case score is the mean of its trials.
        self.assertEqual(hours.scores["exactMatch"], Scored(score=0.5))

        suite: SuiteStats = (report.suite or {})["exactMatch"]
        self.assertEqual(suite.mean, 0.75)
        # pass@k: at least one of k trials passes; pass^k: all k trials pass. Index k - 1.
        self.assertEqual(suite.pass_at_k[0], 0.75)
        self.assertAlmostEqual(suite.pass_at_k[1] or 0, (1 + 5 / 6) / 2, places=12)
        self.assertAlmostEqual(suite.pass_hat_k[1] or 0, (1 + 1 / 6) / 2, places=12)
        # With several trials per case, outcomes are correlated: no Wilson interval.
        self.assertIsNone(suite.wilson)
