# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""check_thresholds over summary scorers, which share the scorers' names."""

from lugos.evals import (
    GoldenSetReport,
    NotScored,
    Scored,
    ScorerSummary,
    ThresholdCheck,
    check_thresholds,
)
from lugos.testing import OfflineTestCase


class SummaryThresholdsTest(OfflineTestCase):
    """A summary scorer's score is its mean."""

    def test_summary_thresholds(self) -> None:
        """given a report with a scored and a not-scored summary, when check_thresholds checks
        them, then the score is the summary's mean and a not-scored summary has no scored case
        """
        report = GoldenSetReport(
            cases=0,
            scorers={"exactMatch": ScorerSummary(mean=1, scored=1, not_scored=0)},
            results=(),
            summaries={"cites": Scored(score=0.25), "judged": NotScored(not_scored="no runs")},
        )

        checks = check_thresholds(report, {"cites": 0.5, "judged": 0.5, "exactMatch": 1})

        self.assertEqual(
            checks,
            (
                ThresholdCheck(scorer="cites", minimum=0.5, mean=0.25, passed=False),
                ThresholdCheck(scorer="exactMatch", minimum=1, mean=1, passed=True),
                ThresholdCheck(
                    scorer="judged", minimum=0.5, mean=None, passed=False, reason="no scored case"
                ),
            ),
        )
