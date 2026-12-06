# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/score-answers-against-the-expected-output.test.ts
"""Task: score answers against each case's expected output with cheap heuristics.

It also adds one score computed over the whole golden set. The test embedder of
`tests/support/embedder.py` stands in for the reference's `hashEmbedder`.
"""

import re
from collections.abc import Iterator, Sequence
from dataclasses import replace

from lugos.core import AgentEvent, JsonValue, RunFinished, RunStarted
from lugos.evals import (
    EvalCase,
    Expected,
    NotScored,
    Scored,
    ScoreResult,
    SummaryInput,
    SummaryScorer,
    ThresholdCheck,
    check_thresholds,
    define_summary_scorer,
    embedding_similarity,
    exact_match,
    includes,
    json_match,
    regex_match,
    run_golden_set,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.embedder import WordEmbedder

CASES = [
    EvalCase(id="refunds", expected=Expected(output="within 14 days")),
    EvalCase(
        id="order", expected=Expected(output={"status": "shipped", "updatedAt": "2026-12-01"})
    ),
    EvalCase(id="chitchat"),
]
OUTPUTS: dict[str, JsonValue] = {
    "refunds": "Refunds are paid within 14 days.",
    "order": '{"status":"shipped","updatedAt":"2026-12-03"}',
    "chitchat": "Hello!",
}


def recorded(case: EvalCase, trial: int) -> Iterator[AgentEvent]:
    """Yield the recorded run of `case`."""
    yield RunStarted(run_id=f"run-{case.id}", agent="help-desk")
    yield RunFinished(stop_reason="end", output=OUTPUTS[case.id])


class ScoreAnswersTest(OfflineAsyncTestCase):
    """Score answers against the expected output."""

    async def test_heuristics(self) -> None:
        """given cases with an expected text, an expected object and none, when the heuristic
        scorers run, then each scores what it compares and a case without an expected output is
        not scored
        """
        report = await run_golden_set(
            cases=CASES,
            run=recorded,
            scorers=[
                exact_match(),
                includes(),
                # A timestamp changes on every run: leave it out of the comparison.
                json_match(ignore=["updatedAt"]),
                replace(regex_match(), name="shape"),
                embedding_similarity(embedder=WordEmbedder(64)),
            ],
        )

        refunds, order, chitchat = report.results
        # Not the same text, but it contains the expected one, which also matches as a pattern.
        self.assertEqual(
            {
                name: refunds.scores[name]
                for name in ("exactMatch", "includes", "jsonMatch", "shape")
            },
            {
                "exactMatch": Scored(score=0),
                "includes": Scored(score=1),
                "jsonMatch": Scored(score=0),
                "shape": Scored(score=1),
            },
        )
        self.assertEqual(order.scores["exactMatch"], Scored(score=0))
        self.assertEqual(order.scores["jsonMatch"], Scored(score=1))
        not_scored = chitchat.scores["exactMatch"]
        self.assertIsInstance(not_scored, NotScored)
        self.assertEqual(getattr(not_scored, "code", None), "not_applicable")
        similarity = refunds.scores["embeddingSimilarity"]
        self.assertIsInstance(similarity, Scored)
        self.assertGreater(getattr(similarity, "score", 0), 0.5)

    async def test_summary_scorer(self) -> None:
        """given a summary scorer counting the cases whose answer cites a number, when the
        golden set runs, then its score is in report.summaries and can gate CI like any scorer
        """

        def cites(runs: Sequence[SummaryInput[EvalCase]]) -> ScoreResult:
            citing = [run for run in runs if re.search(r"\d", str(run.result.output))]
            return Scored(score=len(citing) / len(runs))

        cites_number: SummaryScorer[EvalCase] = define_summary_scorer(
            name="citesNumber", score=cites
        )

        report = await run_golden_set(
            cases=CASES, run=recorded, scorers=[exact_match()], summary_scorers=[cites_number]
        )

        self.assertEqual(report.summaries, {"citesNumber": Scored(score=2 / 3)})
        self.assertEqual(
            check_thresholds(report, {"citesNumber": 0.5}),
            (ThresholdCheck(scorer="citesNumber", minimum=0.5, mean=2 / 3, passed=True),),
        )
