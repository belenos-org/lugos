# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/score-production-runs-in-the-background.test.ts
"""Task: score a sample of production runs as they end, without slowing the answers down.

The results go to the application's own store.
"""

from collections.abc import Sequence
from itertools import count

from lugos.core import Budget, FinishPart, FinishReason, TextDeltaPart, define_agent
from lugos.evals import (
    EvalCase,
    Feedback,
    Scored,
    ScoredAgent,
    Scorer,
    ScorerInput,
    define_scorer,
    scored_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

HELP_DESK = define_agent(
    name="help-desk",
    model=fake_model(
        [
            [
                TextDeltaPart(delta="Refunds are paid within 14 days."),
                FinishPart(finish_reason=FinishReason(unified="stop")),
            ],
            [
                TextDeltaPart(delta="We open at 9."),
                FinishPart(finish_reason=FinishReason(unified="stop")),
            ],
        ]
    ),
    budget=Budget(max_steps=1),
    clock=fixed_clock(0),
    ids=sequential_ids("run-"),
)

# A cheap check a production run can pass without an expected answer.
concise: Scorer[EvalCase] = define_scorer(
    name="concise",
    score=lambda input: Scored(score=1 if len(str(input.result.output)) <= 80 else 0),
)

DECEMBER_3 = 1796256000000
"""2026-12-03T00:00:00Z, in milliseconds."""


class ScoreInTheBackgroundTest(OfflineAsyncTestCase):
    """Score production runs in the background."""

    async def test_sampled_run_reaches_the_sink(self) -> None:
        """given a scored agent sampling every other run, when the application serves two
        questions, then the answers are unchanged and the sampled run reaches the sink as
        feedback
        """
        stored: list[Feedback] = []
        errors: list[object] = []
        runs = count()

        # The sampling rate is the application's: here, every other run.
        def every_other(run: ScorerInput[EvalCase]) -> bool:
            return next(runs) % 2 == 0

        # The application's store; a failing store goes to on_error, never to the user.
        def store(records: Sequence[Feedback]) -> None:
            stored.extend(records)

        agent: ScoredAgent = scored_agent(
            HELP_DESK,
            scorers=[concise],
            sample=every_other,
            sink=store,
            clock=fixed_clock(DECEMBER_3),
            on_error=errors.append,
            on_drop=lambda run_id: errors.append(f"dropped {run_id}"),
        )

        first = await agent.run("When are refunds paid?").result
        second = await agent.run("When do you open?").result
        # Before shutting down, wait for the scorings still pending.
        await agent.flush()

        self.assertEqual(
            [first.output, second.output], ["Refunds are paid within 14 days.", "We open at 9."]
        )
        self.assertEqual(stored, [Feedback(run_id="run-1", name="concise", at=DECEMBER_3, value=1)])
        self.assertEqual(errors, [])
