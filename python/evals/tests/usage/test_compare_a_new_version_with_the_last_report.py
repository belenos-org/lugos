# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/compare-a-new-version-with-the-last-report.test.ts
"""Task: compare the golden-set report of a new version with the last one, case by case.

The comparison comes before deciding whether the new version is better.
"""

from collections.abc import Callable, Iterator

from lugos.core import AgentEvent, RunFinished, RunStarted
from lugos.evals import (
    EvalCase,
    Expected,
    ReportComparison,
    ScorerComparison,
    Unpaired,
    compare_reports,
    exact_match,
    format_comparison,
    run_golden_set,
)
from lugos.testing import OfflineAsyncTestCase, seeded_random

CASES = [
    EvalCase(id=id, expected=Expected(output=f"answer to {id}"))
    for id in ("refunds", "hours", "shipping", "returns")
]


def run(wrong: list[str]) -> Callable[[EvalCase, int], Iterator[AgentEvent]]:
    """Return a version's answers as recorded runs, wrong on the cases in `wrong`."""

    def recorded(case: EvalCase, trial: int) -> Iterator[AgentEvent]:
        output = "I do not know." if case.id in wrong else f"answer to {case.id}"
        yield RunStarted(run_id=f"run-{case.id}", agent="help-desk")
        yield RunFinished(stop_reason="end", output=output)

    return recorded


class CompareANewVersionTest(OfflineAsyncTestCase):
    """Compare a new version with the last report."""

    async def test_compare(self) -> None:
        """given the reports of two versions, when compareReports pairs their cases, then it
        gives the mean difference, the cases that improved or regressed, a sign-test p-value
        and, with a seeded random source, a bootstrap interval
        """
        # The new version fixes "hours" and breaks nothing.
        last = await run_golden_set(
            cases=CASES, run=run(["hours", "returns"]), scorers=[exact_match()]
        )
        next_version = await run_golden_set(
            cases=CASES, run=run(["returns"]), scorers=[exact_match()]
        )

        # The resample count is the application's choice, like the random source.
        random = seeded_random(7)
        comparison: ReportComparison = compare_reports(
            last, next_version, random=random.next, resamples=1000
        )

        exact: ScorerComparison = comparison.scorers["exactMatch"]
        self.assertEqual(exact.pairs, 4)
        self.assertEqual(exact.mean_difference, 0.25)
        self.assertEqual(exact.improved, ("hours",))
        self.assertEqual(exact.regressed, ())
        # One discordant case is no evidence: the sign test says so.
        self.assertEqual(exact.sign_test_p, 1)
        self.assertIsNotNone(exact.interval)
        self.assertLessEqual((exact.interval or (1, 1))[0], 0.25)
        unpaired: Unpaired = comparison.unpaired_cases
        self.assertEqual(unpaired, Unpaired(base=(), candidate=()))
        # The same report pair gives the same Markdown, ready for a pull request comment.
        self.assertIn("| exactMatch | 4 | 0.250 | 1 | 0 | 1.0000 |", format_comparison(comparison))
