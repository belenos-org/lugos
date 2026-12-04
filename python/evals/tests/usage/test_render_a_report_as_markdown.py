# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/render-a-report-as-markdown.test.ts
"""Render a report as Markdown.

Task: render a golden-set report as a Markdown table, for a pull request or a job summary. This
file shows the exact text, which stays the same for the same report, and the cells a hostile case
id cannot break.
"""

from lugos.evals import (
    CaseScores,
    GoldenSetReport,
    NotScored,
    Scored,
    ScorerSummary,
    format_report,
)
from lugos.testing import OfflineTestCase


class RenderAReportAsMarkdownTest(OfflineTestCase):
    """Render a report as Markdown."""

    def test_same_markdown(self) -> None:
        """FR-EV2: given a GoldenSetReport with two scorers, scored and not-scored cases and long
        decimals, and a copy with its scorers reordered, when formatReport renders them, then the
        outputs are the same Markdown: scorers by name, cases in order, three decimals,
        not-scored cases apart, no date
        """
        # A report as a golden-set run returns it, or as read back with report_from_json.
        report = GoldenSetReport(
            cases=3,
            scorers={
                "citationsInContext": ScorerSummary(mean=(1 / 3 + 1) / 2, scored=2, not_scored=1),
                "abstainedCorrectly": ScorerSummary(mean=1 / 3, scored=3, not_scored=0),
            },
            results=(
                CaseScores(
                    case_id="q2",
                    scores={
                        "citationsInContext": Scored(score=1 / 3),
                        "abstainedCorrectly": Scored(score=1),
                    },
                ),
                CaseScores(
                    case_id="q1",
                    scores={
                        "citationsInContext": Scored(score=1),
                        "abstainedCorrectly": Scored(score=0),
                    },
                ),
                CaseScores(
                    case_id="q3",
                    scores={
                        "citationsInContext": NotScored(not_scored="no citation"),
                        "abstainedCorrectly": Scored(score=0),
                    },
                ),
            ),
        )
        # The same report built in another order, as another run of the same code may produce it.
        copy = GoldenSetReport(
            cases=3,
            scorers=dict(reversed(list(report.scorers.items()))),
            results=tuple(
                CaseScores(case_id=row.case_id, scores=dict(reversed(list(row.scores.items()))))
                for row in report.results
            ),
        )

        outputs = [format_report(report), format_report(report), format_report(copy)]

        self.assertEqual(outputs[1], outputs[0])
        self.assertEqual(outputs[2], outputs[0])
        self.assertEqual(
            outputs[0],
            "\n".join(
                [
                    "# Golden-set report",
                    "",
                    "Cases: 3",
                    "",
                    "## Scorers",
                    "",
                    "| Scorer | Mean | Scored | Not scored |",
                    "| --- | ---: | ---: | ---: |",
                    "| abstainedCorrectly | 0.333 | 3 | 0 |",
                    "| citationsInContext | 0.667 | 2 | 1 |",
                    "",
                    "## Cases",
                    "",
                    "| Case | abstainedCorrectly | citationsInContext |",
                    "| --- | ---: | ---: |",
                    "| q2 | 1.000 | 0.333 |",
                    "| q1 | 0.000 | 1.000 |",
                    "| q3 | 0.000 | not scored |",
                    "",
                ]
            ),
        )

    def test_escaped_cells(self) -> None:
        """given a scorer with no scored case and a case id holding a backslash, a pipe and a line
        break, when formatReport renders the report, then the scorer reads "no scored case" and
        the id is escaped (a backslash doubled, a pipe escaped, a line break folded) so the table
        keeps its shape
        """
        report = GoldenSetReport(
            cases=1,
            scorers={"judge|v2": ScorerSummary(mean=None, scored=0, not_scored=1)},
            results=(
                CaseScores(
                    case_id="q\\|1\nsecond line",
                    scores={"judge|v2": NotScored(not_scored="no judge model")},
                ),
            ),
        )

        self.assertEqual(
            format_report(report),
            "\n".join(
                [
                    "# Golden-set report",
                    "",
                    "Cases: 1",
                    "",
                    "## Scorers",
                    "",
                    "| Scorer | Mean | Scored | Not scored |",
                    "| --- | ---: | ---: | ---: |",
                    "| judge\\|v2 | no scored case | 0 | 1 |",
                    "",
                    "## Cases",
                    "",
                    "| Case | judge\\|v2 |",
                    "| --- | ---: |",
                    "| q\\\\\\|1 second line | not scored |",
                    "",
                ]
            ),
        )
