# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/default-report.test.ts
"""FR-EVL0 (ADR 0014, section 2): with no new option, the report is exactly 0.9.0's.

The report, its Markdown and the threshold check; the literals below are the reference's,
captured from 0.9.0, and equality also refuses any field set where 0.9.0 had none.
"""

from collections.abc import Iterator

from lugos.core import (
    AgentEvent,
    Invalid,
    Issue,
    JsonValue,
    RunFinished,
    RunStarted,
    StepStarted,
    ToolCall,
    ToolCalled,
    Valid,
)
from lugos.evals import (
    CaseScores,
    EvalCase,
    GoldenSetReport,
    NotScored,
    Scored,
    ScoredRun,
    ScoreResult,
    ScorerInput,
    ScorerSummary,
    ThresholdCheck,
    abstained_correctly,
    check_thresholds,
    define_scorer,
    format_report,
    run_golden_set,
    schema_valid,
)
from lugos.testing import OfflineAsyncTestCase

CASES = [
    EvalCase(id="answered", should_abstain=False),
    EvalCase(id="abstained", should_abstain=True),
    EvalCase(id="unlabelled"),
]


def recorded(case: EvalCase, trial: int) -> Iterator[AgentEvent]:
    """Yield the recorded run of `case`."""
    yield RunStarted(run_id=f"run-{case.id}", agent="help-desk")
    yield StepStarted(step=1)
    yield ToolCalled(call=ToolCall(call_id="c1", name="search", input='{"q":"refunds"}'))
    output = "" if case.id == "abstained" else "Within 14 days."
    yield RunFinished(stop_reason="end", output=output)


def any_string(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Accept a non-empty string."""
    if isinstance(value, str) and value != "":
        return Valid(value=value)
    return Invalid(issues=(Issue(message="empty"),))


def abstained(run: ScoredRun) -> bool:
    """Read an empty answer as an abstention."""
    return run.result.output == ""


def judge(input: ScorerInput[EvalCase]) -> ScoreResult:
    """Score the answered case 0.5; there is no judge model for the others."""
    if input.case.id == "answered":
        return Scored(score=0.5)
    return NotScored(not_scored="no judge model")


SCORERS = [
    abstained_correctly(abstained=abstained),
    schema_valid(any_string),
    define_scorer(name="judge", score=judge),
]

MARKDOWN_090 = "\n".join(
    [
        "# Golden-set report",
        "",
        "Cases: 3",
        "",
        "## Scorers",
        "",
        "| Scorer | Mean | Scored | Not scored |",
        "| --- | ---: | ---: | ---: |",
        "| abstainedCorrectly | 1.000 | 2 | 1 |",
        "| judge | 0.500 | 1 | 2 |",
        "| schemaValid | 0.667 | 3 | 0 |",
        "",
        "## Cases",
        "",
        "| Case | abstainedCorrectly | judge | schemaValid |",
        "| --- | ---: | ---: | ---: |",
        "| answered | 1.000 | 0.500 | 1.000 |",
        "| abstained | 1.000 | not scored | 0.000 |",
        "| unlabelled | not scored | not scored | 1.000 |",
        "",
    ]
)


class DefaultReportTest(OfflineAsyncTestCase):
    """FR-EVL0."""

    async def test_default_report(self) -> None:
        """FR-EVL0: given existing golden sets with no new option, when runGoldenSet,
        formatReport and checkThresholds run, then the output is deep-equal to 0.9.0 and carries
        no new key
        """
        report = await run_golden_set(cases=CASES, run=recorded, scorers=SCORERS)

        no_judge = NotScored(not_scored="no judge model")
        self.assertEqual(
            report,
            GoldenSetReport(
                cases=3,
                scorers={
                    "abstainedCorrectly": ScorerSummary(mean=1, scored=2, not_scored=1),
                    "schemaValid": ScorerSummary(mean=2 / 3, scored=3, not_scored=0),
                    "judge": ScorerSummary(mean=0.5, scored=1, not_scored=2),
                },
                results=(
                    CaseScores(
                        case_id="answered",
                        scores={
                            "abstainedCorrectly": Scored(score=1),
                            "schemaValid": Scored(score=1),
                            "judge": Scored(score=0.5),
                        },
                    ),
                    CaseScores(
                        case_id="abstained",
                        scores={
                            "abstainedCorrectly": Scored(score=1),
                            "schemaValid": Scored(score=0),
                            "judge": no_judge,
                        },
                    ),
                    CaseScores(
                        case_id="unlabelled",
                        scores={
                            "abstainedCorrectly": NotScored(
                                not_scored="case unlabelled has no shouldAbstain label"
                            ),
                            "schemaValid": Scored(score=1),
                            "judge": no_judge,
                        },
                    ),
                ),
            ),
        )
        self.assertEqual(format_report(report), MARKDOWN_090)
        self.assertEqual(
            check_thresholds(report, {"judge": 0.6, "schemaValid": 0.5}),
            (
                ThresholdCheck(scorer="judge", minimum=0.6, mean=0.5, passed=False),
                ThresholdCheck(scorer="schemaValid", minimum=0.5, mean=2 / 3, passed=True),
            ),
        )
