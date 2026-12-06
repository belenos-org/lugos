# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/grade-answers-with-a-judge-model.test.ts
"""Task: grade free-text answers with a judge model of your choice.

Check the judge against human labels before trusting it, and see what happens when the judge
answers badly.
"""

import json
from collections.abc import Iterator
from dataclasses import replace

from lugos.core import (
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    ReportedUsage,
    RunFinished,
    RunStarted,
    SystemMessage,
    TextDeltaPart,
    Usage,
    message_to_json,
)
from lugos.evals import (
    Agreement,
    Expected,
    JudgeOptions,
    JudgeScale,
    LabelPair,
    NotScored,
    RunCase,
    Scored,
    ScorerSummary,
    agreement,
    judge_scorer,
    run_golden_set,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

CASES = [
    RunCase(
        id="refund-delay",
        input="When are refunds paid?",
        expected=Expected(output="Within 14 days."),
    ),
    RunCase(id="opening-hours", input="When do you open?", expected=Expected(output="At 9.")),
]

# The answers of the agent under test, as recorded events.
ANSWERS = {
    "refund-delay": "You get your money back within two weeks.",
    "opening-hours": "We open at 10.",
}


def recorded(case: RunCase, trial: int) -> Iterator[AgentEvent]:
    """Yield the recorded run of `case`."""
    yield RunStarted(run_id=f"run-{case.id}", agent="help-desk")
    yield RunFinished(stop_reason="end", output=ANSWERS[case.id])


# The judge's model is the application's own adapter; here a scripted one, offline. The judge
# answers JSON in a schema lugos fixes: its reasoning first, then its verdict.
JUDGE_MODEL = fake_model(
    [
        [
            TextDeltaPart(delta='{"reasoning":"Two weeks is 14 days.","label":"correct"}'),
            FinishPart(
                finish_reason=FinishReason(unified="stop"),
                usage=ReportedUsage(input_tokens=80, output_tokens=12),
            ),
        ],
        [
            TextDeltaPart(delta='{"reasoning":"10 is not 9.","label":"wrong"}'),
            FinishPart(
                finish_reason=FinishReason(unified="stop"),
                usage=ReportedUsage(input_tokens=78, output_tokens=10),
            ),
        ],
    ]
)

# Rubric, model, budget and scale are the application's choices: lugos has no default judge.
JUDGE = JudgeOptions(
    name="correctness",
    model=JUDGE_MODEL,
    rubric="Say whether the answer states the same fact as the expected answer.",
    budget=Budget(max_steps=1, max_output_tokens=200),
    clock=fixed_clock(0),
    ids=sequential_ids("judge"),
)
SCALE: JudgeScale = {"correct": 1, "wrong": 0}


class GradeAnswersTest(OfflineAsyncTestCase):
    """Grade answers with a judge model."""

    async def test_labels(self) -> None:
        """given a judge scorer with a rubric and labels, when the golden set runs, then each
        case gets the label score, the judge reasoning as explanation and the judge usage
        """
        report = await run_golden_set(
            cases=CASES, run=recorded, scorers=[judge_scorer(JUDGE, scale=SCALE)]
        )

        self.assertEqual(
            [result.scores["correctness"] for result in report.results],
            [
                Scored(
                    score=1,
                    label="correct",
                    explanation="Two weeks is 14 days.",
                    usage=Usage(input_tokens=80, output_tokens=12),
                ),
                Scored(
                    score=0,
                    label="wrong",
                    explanation="10 is not 9.",
                    usage=Usage(input_tokens=78, output_tokens=10),
                ),
            ],
        )
        # The judged material reaches the judge only as data in its user message.
        request = JUDGE_MODEL.requests[0]
        self.assertEqual(request.messages[0], SystemMessage(content=JUDGE.rubric))
        self.assertIn("two weeks", json.dumps(message_to_json(request.messages[1])))

    async def test_reply_outside_the_schema(self) -> None:
        """given a judge whose reply is not in the schema, when a case is scored, then the case
        is not scored with code output_invalid, never 0
        """
        rambling = fake_model(
            [
                [
                    TextDeltaPart(delta="Looks correct to me."),
                    FinishPart(finish_reason=FinishReason(unified="stop")),
                ]
            ]
        )
        report = await run_golden_set(
            cases=CASES[:1],
            run=recorded,
            scorers=[judge_scorer(replace(JUDGE, model=rambling), scale=SCALE)],
        )

        result = report.results[0].scores["correctness"]
        self.assertIsInstance(result, NotScored)
        self.assertEqual(getattr(result, "code", None), "output_invalid")
        self.assertEqual(
            report.scorers["correctness"], ScorerSummary(mean=None, scored=0, not_scored=1)
        )

    def test_agreement(self) -> None:
        """given labels from the judge and from a human reviewer on the same items, when
        agreement runs, then it gives the observed agreement and Cohen kappa
        """
        pairs = [
            LabelPair(id="q1", judge="correct", human="correct"),
            LabelPair(id="q2", judge="correct", human="wrong"),
            LabelPair(id="q3", judge="wrong", human="wrong"),
            LabelPair(id="q4", judge="wrong", human="wrong"),
        ]

        result: Agreement = agreement(pairs)

        # 3 of 4 agree; chance agreement is 0.5 x 0.25 + 0.5 x 0.75 = 0.5, so kappa = 0.5.
        self.assertEqual(result, Agreement(agreement=0.75, kappa=0.5))
