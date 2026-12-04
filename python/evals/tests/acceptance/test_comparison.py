# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/comparison.test.ts
"""FR-EVL16: comparing two reports (ADR 0014, section 8).

The reference values are those of ADR 0014, section 7, and a bootstrap worked by hand, written
here as constants.
"""

from collections.abc import Callable, Mapping

from lugos.core import LugosConfigError
from lugos.evals import (
    CaseScores,
    GoldenSetReport,
    NotScored,
    Scored,
    ScoreResult,
    Unpaired,
    compare_reports,
    format_comparison,
)
from lugos.testing import OfflineTestCase

# Reference value of ADR 0014, section 7: m+ = 1, m- = 7.
SIGN_TEST_1_7 = 0.0703125


def report(scores: Mapping[str, Mapping[str, ScoreResult]]) -> GoldenSetReport:
    """Return a report of these per-case scores; compare_reports reads nothing else."""
    results = tuple(CaseScores(case_id=case, scores=by) for case, by in scores.items())
    return GoldenSetReport(cases=len(results), scorers={}, results=results)


def sequence(draws: list[float]) -> Callable[[], float]:
    """Return a random source that repeats `draws`."""
    state = {"next": 0}

    def draw() -> float:
        value = draws[state["next"] % len(draws)]
        state["next"] += 1
        return value

    return draw


class ComparisonTest(OfflineTestCase):
    """FR-EVL16."""

    def test_comparison(self) -> None:
        """FR-EVL16: given two reports with paired, unpaired and tied cases, when compareReports
        runs, then the mean differences, improved and regressed cases, unpaired ids and sign-test
        p equal the reference values, the bootstrap interval comes only with random and resamples
        and repeats with the same sequence, and formatComparison is deterministic
        """
        base: dict[str, Mapping[str, ScoreResult]] = {
            "up": {"quality": Scored(score=0)},
            "tie": {"quality": Scored(score=1)},
            "only-base": {"quality": Scored(score=1)},
            "not-scored": {"quality": Scored(score=1), "old": Scored(score=1)},
        }
        candidate: dict[str, Mapping[str, ScoreResult]] = {
            "up": {"quality": Scored(score=1)},
            "tie": {"quality": Scored(score=1)},
            "only-candidate": {"quality": Scored(score=0)},
            "not-scored": {
                "quality": NotScored(not_scored="judge failed", code="judge_failed"),
                "fresh": Scored(score=1),
            },
        }
        for index in range(1, 8):
            base[f"down-{index}"] = {"quality": Scored(score=1)}
            candidate[f"down-{index}"] = {"quality": Scored(score=0.5)}

        comparison = compare_reports(report(base), report(candidate))

        # Only the scorers of both reports are compared.
        self.assertEqual(list(comparison.scorers), ["quality"])
        quality = comparison.scorers["quality"]
        # 9 pairs: one +1, seven -0.5 and one tie.
        self.assertEqual(quality.pairs, 9)
        assert quality.mean_difference is not None
        self.assertAlmostEqual(quality.mean_difference, -2.5 / 9, places=12)
        self.assertEqual(quality.improved, ("up",))
        self.assertEqual(quality.regressed, tuple(f"down-{index}" for index in range(1, 8)))
        self.assertAlmostEqual(quality.sign_test_p, SIGN_TEST_1_7, places=12)
        self.assertIsNone(quality.interval)
        self.assertEqual(
            comparison.unpaired_cases, Unpaired(base=("only-base",), candidate=("only-candidate",))
        )
        self.assertEqual(comparison.unpaired_scorers, Unpaired(base=("old",), candidate=("fresh",)))
        self.assertEqual(
            format_comparison(comparison),
            format_comparison(compare_reports(report(base), report(candidate))),
        )
        self.assertIn(
            "| quality | 9 | -0.278 | 1 | 7 | 0.0703 | — |", format_comparison(comparison)
        )

        # A scorer name cannot break the table.
        piped = compare_reports(
            report({"a": {"x|y": Scored(score=0)}}), report({"a": {"x|y": Scored(score=1)}})
        )
        self.assertIn("| x\\|y | 1 |", format_comparison(piped))

        # The bootstrap, worked by hand: differences [+1, -0.5, 0] in base order; B = 4 resamples
        # of 3 draws, index floor(r x 3). The draws pick (0,0,0), (1,1,1), (2,2,2) and (0,1,2):
        # means 1, -0.5, 0 and 1/6, sorted -0.5, 0, 1/6, 1. At level 0.5 the nearest ranks are
        # ceil(4 x 0.25) = 1 and ceil(4 x 0.75) = 3: the interval is [-0.5, 1/6].
        small_base = report(
            {
                "a": {"q": Scored(score=0)},
                "b": {"q": Scored(score=1)},
                "c": {"q": Scored(score=1)},
            }
        )
        small_candidate = report(
            {
                "a": {"q": Scored(score=1)},
                "b": {"q": Scored(score=0.5)},
                "c": {"q": Scored(score=1)},
            }
        )
        draws = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0, 0.5, 0.99]

        first = compare_reports(
            small_base, small_candidate, random=sequence(draws), resamples=4, level=0.5
        )
        again = compare_reports(
            small_base, small_candidate, random=sequence(draws), resamples=4, level=0.5
        )

        interval = first.scorers["q"].interval
        assert interval is not None
        self.assertAlmostEqual(interval[0], -0.5, places=12)
        self.assertAlmostEqual(interval[1], 1 / 6, places=12)
        self.assertEqual(again, first)
        with self.assertRaises(LugosConfigError):
            compare_reports(small_base, small_candidate, random=lambda: 1, resamples=4)
        bad: list[tuple[int, float]] = [(0, 0.95), (4, 0), (4, 1), (4, 5)]
        for resamples, level in bad:
            with self.subTest(resamples=resamples, level=level):
                with self.assertRaises(LugosConfigError):
                    compare_reports(
                        small_base,
                        small_candidate,
                        random=lambda: 0,
                        resamples=resamples,
                        level=level,
                    )

        # A balanced comparison of many cases stays at p = 1: no underflow to 0 past 1,074 pairs.
        def many(up: int, down: int) -> float:
            before: dict[str, Mapping[str, ScoreResult]] = {}
            after: dict[str, Mapping[str, ScoreResult]] = {}
            for index in range(up + down):
                before[f"c{index}"] = {"q": Scored(score=0 if index < up else 1)}
                after[f"c{index}"] = {"q": Scored(score=1 if index < up else 0)}
            return compare_reports(report(before), report(after)).scorers["q"].sign_test_p

        self.assertEqual(many(550, 550), 1)
        self.assertGreater(many(1000, 1100), 0.01)
        self.assertEqual(many(0, 2000), 0)
