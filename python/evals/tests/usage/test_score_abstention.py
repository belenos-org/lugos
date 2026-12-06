# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/score-abstention.test.ts
"""Task: check that the agent says "I do not know" exactly when it should.

This file shows every outcome of `abstained_correctly`, the unlabelled case included, and an
abstention read from the run's events rather than from a fixed refusal text.
"""

from dataclasses import dataclass

from lugos.core import (
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    ReportedUsage,
    RunFinished,
    RunHandle,
    RunStarted,
    TextDeltaPart,
    ToolResult,
    ToolResultReported,
    define_agent,
)
from lugos.evals import (
    CaseScores,
    EvalCase,
    NotScored,
    Scored,
    ScoredRun,
    ScorerSummary,
    abstained_correctly,
    run_golden_set,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


@dataclass(frozen=True, slots=True, kw_only=True)
class Question(EvalCase):
    """A case with the reply the scripted model gives."""

    reply: str


ABSTENTION = "I do not know."


def abstained(run: ScoredRun) -> bool:
    """Read an abstention as the exact refusal text: the application's decision."""
    return run.result.output == ABSTENTION


def answer_with(case: Question, trial: int) -> RunHandle:
    """Run the help desk on a model scripted to give the case's reply."""
    return define_agent(
        name="help-desk",
        model=fake_model(
            [
                [
                    TextDeltaPart(delta=case.reply),
                    FinishPart(
                        finish_reason=FinishReason(unified="stop"),
                        usage=ReportedUsage(input_tokens=20, output_tokens=4),
                    ),
                ]
            ]
        ),
        budget=Budget(max_steps=2),
        clock=fixed_clock(0),
        ids=sequential_ids(case.id),
    ).run(case.id)


class ScoreAbstentionTest(OfflineAsyncTestCase):
    """Score abstention."""

    async def test_labelled_cases(self) -> None:
        """FR-SC1: given cases labelled to abstain or answer, observed runs and a caller
        abstained accessor, when abstainedCorrectly scores them, then matching cases score 1,
        others 0 and an unlabelled case is not scored
        """
        cases = [
            Question(id="abstains-rightly", should_abstain=True, reply=ABSTENTION),
            Question(id="answers-rightly", should_abstain=False, reply="Within 14 days."),
            Question(id="answers-wrongly", should_abstain=True, reply="The cat is grey."),
            Question(id="abstains-wrongly", should_abstain=False, reply=ABSTENTION),
            Question(id="unlabelled", reply="Within 14 days."),
        ]

        report = await run_golden_set(
            cases=cases, run=answer_with, scorers=[abstained_correctly(abstained=abstained)]
        )

        self.assertEqual(
            [(result.case_id, result.scores["abstainedCorrectly"]) for result in report.results],
            [
                ("abstains-rightly", Scored(score=1)),
                ("answers-rightly", Scored(score=1)),
                ("answers-wrongly", Scored(score=0)),
                ("abstains-wrongly", Scored(score=0)),
                (
                    "unlabelled",
                    NotScored(not_scored="case unlabelled has no shouldAbstain label"),
                ),
            ],
        )
        self.assertEqual(
            report.scorers["abstainedCorrectly"], ScorerSummary(mean=0.5, scored=4, not_scored=1)
        )

    async def test_abstention_from_events(self) -> None:
        """given a retrieval agent whose search tool reports abstain: true when it finds nothing,
        when abstained reads the run events, then the score follows what the tool found,
        whatever the wording of the answer
        """

        # More robust than matching a refusal text: the citation shape `{ abstain, passages }`
        # says whether retrieval found anything, and the scorer receives every event of the run.
        def search_found_nothing(run: ScoredRun) -> bool:
            return any(
                isinstance(event, ToolResultReported)
                and event.result.name == "search"
                and isinstance(event.result.output, dict)
                and event.result.output.get("abstain") is True
                for event in run.events
            )

        def recorded(abstain: bool, answer: str) -> list[AgentEvent]:
            return [
                RunStarted(run_id="run-1", agent="help-desk"),
                ToolResultReported(
                    result=ToolResult(
                        call_id="call-1",
                        name="search",
                        kind="value",
                        output={"abstain": abstain, "passages": []},
                    )
                ),
                RunFinished(stop_reason="end", output=answer),
            ]

        runs = {
            "office-cat": recorded(True, "Sorry, nothing on that."),
            "refund-delay": recorded(True, "Within 14 days."),
        }

        report = await run_golden_set(
            cases=[
                EvalCase(id="office-cat", should_abstain=True),
                EvalCase(id="refund-delay", should_abstain=False),
            ],
            run=lambda case, trial: runs.get(case.id, []),
            scorers=[abstained_correctly(abstained=search_found_nothing)],
        )

        self.assertEqual(
            report.results,
            (
                CaseScores(case_id="office-cat", scores={"abstainedCorrectly": Scored(score=1)}),
                CaseScores(case_id="refund-delay", scores={"abstainedCorrectly": Scored(score=0)}),
            ),
        )
