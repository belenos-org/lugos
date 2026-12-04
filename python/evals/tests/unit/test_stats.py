# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Trial and suite statistics, and the report's summaries (ADR 0014, section 7).

The expected values are the reference values of ADR 0014, section 7 (as the reference's
trials.test.ts writes them), and those of the reference's `trials` fixture report. The
golden-set runner that calls these functions comes with T20c2.
"""

import json
from pathlib import Path

from lugos.evals import Scored, TrialStats, report_from_json
from lugos.evals._domain.report import build_report
from lugos.evals._domain.stats import suite_stats, trial_stats
from lugos.testing import OfflineTestCase

TRIALS = Path(__file__).resolve().parents[4] / "conformance/fixtures/evals/trials/report.json"

PASS_AT_2_N5_C2 = 0.7
PASS_HAT_2_N5_C2 = 0.1
WILSON_8_OF_10 = (0.4902, 0.9433)


class StatsTest(OfflineTestCase):
    """The statistics equal the reference's."""

    def test_reference_values(self) -> None:
        """given the trials of ADR 0014, section 7, when trial_stats and suite_stats run, then
        pass@k, pass^k, the variance, the standard error and the Wilson interval equal the
        reference values, an unscored case counts in no n, and a k above a case's n is None
        """
        two_of_five = trial_stats([1, 0, 1, 0, 0], 1)
        suite = suite_stats([two_of_five], 5)
        self.assertAlmostEqual(suite.pass_at_k[1] or 0, PASS_AT_2_N5_C2, places=12)
        self.assertAlmostEqual(suite.pass_hat_k[1] or 0, PASS_HAT_2_N5_C2, places=12)
        self.assertEqual(len(suite.pass_at_k), 5)
        self.assertIsNone(suite.wilson)

        varied = trial_stats([1, 0, 1, 1], 1)
        self.assertEqual((varied.mean, varied.variance, varied.flaky), (0.75, 0.25, True))
        empty = trial_stats([], 1)
        self.assertEqual((empty.n, empty.passes, empty.mean, empty.variance), (0, 0, None, None))
        self.assertFalse(empty.flaky)
        uneven = suite_stats([trial_stats([1, 1], 1), trial_stats([1], 1)], 2)
        self.assertEqual(uneven.pass_at_k, (1, 1))
        self.assertIsNone(suite_stats([trial_stats([1], 1)], 2).pass_at_k[1])

        spread = suite_stats([trial_stats([s], 1) for s in (1, 0.5, 0)], 1)
        self.assertEqual(spread.mean, 0.5)
        self.assertAlmostEqual(spread.standard_error or 0, 0.288675, places=6)

        ten = suite_stats([trial_stats([1 if i < 8 else 0], 1) for i in range(10)], 1)
        assert ten.wilson is not None
        self.assertAlmostEqual(ten.wilson[0], WILSON_8_OF_10[0], places=4)
        self.assertAlmostEqual(ten.wilson[1], WILSON_8_OF_10[1], places=4)

    def test_fixture_values(self) -> None:
        """given the trial scores of the reference's trials fixture, when trial_stats,
        suite_stats and build_report run, then each case's statistics, the suite and the
        scorers' summaries equal the fixture's, bit for bit
        """
        report = report_from_json(json.loads(json.loads(TRIALS.read_text("utf-8"))["report"]))
        names = list(report.scorers)
        for name in names:
            with self.subTest(scorer=name):
                stats: list[TrialStats] = []
                for case in report.results:
                    scores = [
                        result.score
                        for trial in case.trials or ()
                        if isinstance(result := trial.scores[name], Scored)
                    ]
                    found = trial_stats(scores, 1)
                    self.assertEqual(found, (case.stats or {})[name])
                    stats.append(found)
                self.assertEqual(suite_stats(stats, 3), (report.suite or {})[name])
        summary = build_report(names, report.results)
        self.assertEqual(summary.scorers, report.scorers)
        self.assertEqual((summary.cases, summary.results), (report.cases, report.results))
