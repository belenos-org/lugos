# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/gate-ci-on-thresholds.test.ts
"""Gate CI on thresholds.

Task: fail a CI job when a scorer's mean falls below the minimum the team agreed on. This file
shows every field of a check and the threshold mistakes. The report is the one the reference's
test gets from its golden set: judges of the application's own giving q1 and q2 a score each and
q3 none, and a third judge, `Judged`, scoring no case.
"""

from lugos.core import LugosConfigError
from lugos.evals import (
    CaseScores,
    GoldenSetReport,
    NotScored,
    Scored,
    ScorerSummary,
    ThresholdCheck,
    check_thresholds,
)
from lugos.testing import OfflineTestCase

_NO_LABEL = NotScored(not_scored="no label")
_NO_JUDGE = NotScored(not_scored="no judge")
report = GoldenSetReport(
    cases=3,
    scorers={
        "relevance": ScorerSummary(mean=0.75, scored=2, not_scored=1),
        "faithfulness": ScorerSummary(mean=0.5, scored=2, not_scored=1),
        "Judged": ScorerSummary(mean=None, scored=0, not_scored=3),
    },
    results=(
        CaseScores(
            case_id="q1",
            scores={"relevance": Scored(score=1), "faithfulness": Scored(score=0.5)}
            | {"Judged": _NO_JUDGE},
        ),
        CaseScores(
            case_id="q2",
            scores={"relevance": Scored(score=0.5), "faithfulness": Scored(score=0.5)}
            | {"Judged": _NO_JUDGE},
        ),
        CaseScores(
            case_id="q3",
            scores={"relevance": _NO_LABEL, "faithfulness": _NO_LABEL, "Judged": _NO_JUDGE},
        ),
    ),
)


class GateCiOnThresholdsTest(OfflineTestCase):
    """Gate CI on thresholds."""

    def test_checks(self) -> None:
        """FR-EV3: given a report and thresholds: one met, one missed, one for a scorer whose
        cases are all not scored; a threshold naming an unknown scorer, when checkThresholds
        checks them, then the first passes; the second fails with its mean and minimum; the
        third fails with "no scored case"; not-scored cases never count as 0; the unknown scorer
        throws LugosConfigError
        """
        checks = check_thresholds(report, {"relevance": 0.75, "faithfulness": 0.7, "Judged": 0.5})

        # Sorted by scorer name in code-unit order, not by locale: capitals first, so Judged comes
        # before faithfulness. relevance's mean is 0.75 over its two scored cases (q3 is not
        # counted as 0, which would give 0.5), and a mean equal to the minimum passes.
        self.assertEqual(
            checks,
            (
                ThresholdCheck(
                    scorer="Judged", mean=None, minimum=0.5, passed=False, reason="no scored case"
                ),
                ThresholdCheck(scorer="faithfulness", mean=0.5, minimum=0.7, passed=False),
                ThresholdCheck(scorer="relevance", mean=0.75, minimum=0.75, passed=True),
            ),
        )

        # A CI script fails the job itself: check_thresholds returns values and never raises on
        # a low score.
        message = "; ".join(
            f"{check.scorer}: {check.reason}"
            if check.mean is None
            else f"{check.scorer}: {check.mean} < {check.minimum}"
            for check in checks
            if not check.passed
        )
        self.assertEqual(message, "Judged: no scored case; faithfulness: 0.5 < 0.7")

        with self.assertRaisesRegex(LugosConfigError, "threshold for unknown scorer relevence"):
            check_thresholds(report, {"relevance": 0.5, "relevence": 0.5})

    def test_inherited_property_name(self) -> None:
        """given a threshold named like an inherited object property, or no threshold at all, when
        checkThresholds checks them, then the property name is an unknown scorer and no threshold
        gives no check
        """
        with self.assertRaisesRegex(LugosConfigError, "threshold for unknown scorer toString"):
            check_thresholds(report, {"toString": 0.5})
        self.assertEqual(check_thresholds(report, {}), ())
