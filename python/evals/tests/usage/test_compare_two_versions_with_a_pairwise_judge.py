# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/compare-two-versions-with-a-pairwise-judge.test.ts
"""Task: decide whether a new version of an agent answers better than the current one.

The judge sees both answers in both orders, so that it cannot favour a position.
"""

import json
from collections.abc import Iterator
from dataclasses import dataclass

from lugos.core import (
    UNSET,
    Absent,
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelStreamPart,
    RunFinished,
    RunStarted,
    TextDeltaPart,
)
from lugos.evals import (
    EvalCase,
    JudgeOptions,
    NotScored,
    PairwiseCompare,
    PairwiseInput,
    PairwiseResult,
    PairwiseVerdict,
    PairwiseVerdicts,
    Scored,
    pairwise_judge,
    pairwise_scorer,
    run_golden_set,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


@dataclass(frozen=True, slots=True, kw_only=True)
class Question(EvalCase):
    """Each case keeps the current version's answer as its baseline."""

    input: str
    baseline: str | None = None


def verdict(value: str) -> list[ModelStreamPart]:
    """Return a judge turn giving `value`."""
    text = json.dumps({"reasoning": "Compared.", "verdict": value}, separators=(",", ":"))
    return [TextDeltaPart(delta=text), FinishPart(finish_reason=FinishReason(unified="stop"))]


def judge_with(script: list[list[ModelStreamPart]]) -> PairwiseCompare:
    """Return a pairwise judge on a scripted model."""
    return pairwise_judge(
        JudgeOptions(
            name="preference",
            model=fake_model(script),
            rubric="Prefer the answer that is correct and shorter.",
            budget=Budget(max_steps=1),
            clock=fixed_clock(0),
            ids=sequential_ids("judge"),
        )
    )


class PairwiseJudgeTest(OfflineAsyncTestCase):
    """Compare two versions with a pairwise judge."""

    async def test_verdicts(self) -> None:
        """given a judge that prefers the candidate in both orders, when compare runs, then the
        verdict is candidate; when the orders disagree, it is a tie
        """
        pair = PairwiseInput(
            input="When are refunds paid?", baseline="Soon.", candidate="Within 14 days."
        )

        # The first run shows the baseline first, the second shows the candidate first.
        agreeing: PairwiseResult = await judge_with([verdict("second"), verdict("first")])(pair)
        positional = await judge_with([verdict("first"), verdict("first")])(pair)

        candidate: PairwiseVerdict = "candidate"
        self.assertEqual(agreeing, PairwiseVerdicts(verdict=candidate, raw=(candidate, candidate)))
        # A judge that always picks whatever comes first prefers neither answer.
        self.assertEqual(positional, PairwiseVerdicts(verdict="tie", raw=("baseline", "candidate")))

    async def test_pairwise_scorer(self) -> None:
        """given a golden set whose cases hold the current answer, when pairwiseScorer scores
        the new version, then a win scores 1, a tie 0.5, a loss 0, and a case without a baseline
        is not scored
        """
        cases = [
            Question(id="refunds", input="When are refunds paid?", baseline="Soon."),
            Question(id="hours", input="When do you open?", baseline="At 9."),
            Question(id="new-question", input="Do you ship abroad?"),
        ]
        new_version = {
            "refunds": "Within 14 days.",
            "hours": "At 9.",
            "new-question": "Yes, within the EU.",
        }

        def recorded(case: Question, trial: int) -> Iterator[AgentEvent]:
            yield RunStarted(run_id=f"run-{case.id}", agent="help-desk")
            yield RunFinished(stop_reason="end", output=new_version[case.id])

        def baseline_of(case: Question) -> JsonValue | Absent:
            return UNSET if case.baseline is None else case.baseline

        compare = judge_with([verdict("second"), verdict("first"), verdict("tie"), verdict("tie")])

        report = await run_golden_set(
            cases=cases, run=recorded, scorers=[pairwise_scorer(compare, baseline_of)]
        )

        self.assertEqual(
            [result.scores["pairwise"] for result in report.results],
            [
                Scored(score=1, label="candidate"),
                Scored(score=0.5, label="tie"),
                NotScored(not_scored="case new-question has no baseline", code="not_applicable"),
            ],
        )
