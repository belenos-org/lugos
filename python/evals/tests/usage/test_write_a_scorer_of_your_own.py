# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/write-a-scorer-of-your-own.test.ts
"""Task: add a rule of the application's own as a scorer, beside the scorers lugos ships.

This file shows a scorer's input and result types, scoring one recorded run directly, and the
mistakes `define_scorer` refuses.
"""

import json
import re
from dataclasses import dataclass

from lugos.core import (
    AgentEvent,
    LugosConfigError,
    RunFailed,
    RunFinished,
    RunStarted,
    SerializableError,
    Usage,
    UsageReported,
    result_from_events,
)
from lugos.evals import (
    EvalCase,
    NotScored,
    Scored,
    ScoredRun,
    Scorer,
    ScoreResult,
    ScorerInput,
    define_scorer,
    run_golden_set,
)
from lugos.testing import OfflineAsyncTestCase


@dataclass(frozen=True, slots=True, kw_only=True)
class Ticket(EvalCase):
    """A case with a token limit of its own."""

    max_output_tokens: int


# A recorded run: the events an agent emitted, as the application logged them.
RECORDED: list[AgentEvent] = [
    RunStarted(run_id="run-1", agent="help-desk"),
    UsageReported(usage=Usage(input_tokens=120, output_tokens=40)),
    RunFinished(stop_reason="end", output="Refunds are paid within 14 days."),
]
RUN = ScoredRun(events=RECORDED, result=result_from_events(RECORDED))


def given(case: EvalCase, run: ScoredRun = RUN) -> ScorerInput[EvalCase]:
    """Return the scorer input of `case` on `run`."""
    return ScorerInput(case=case, events=run.events, result=run.result)


class WriteAScorerTest(OfflineAsyncTestCase):
    """Write a scorer of your own."""

    async def test_scores(self) -> None:
        """given a token limit stored on each case and an asynchronous judge of the caller's own,
        when they are defined with defineScorer and score a recorded run, then each returns a
        score in [0, 1] or a reason why the run is not scored
        """

        # The case type flows into the scorer: `case.max_output_tokens` is an int here.
        def limit(input: ScorerInput[Ticket]) -> ScoreResult:
            within = input.result.usage.output_tokens <= input.case.max_output_tokens
            return Scored(score=1 if within else 0)

        within_limit: Scorer[Ticket] = define_scorer(name="withinLimit", score=limit)

        # A judge model, a lookup or any other asynchronous rule: lugos only needs the awaitable.
        async def delay(input: ScorerInput[EvalCase]) -> ScoreResult:
            if isinstance(input.result.output, str):
                return Scored(score=1 if re.search(r"\d+ days", input.result.output) else 0)
            return NotScored(not_scored="the run gave no text answer")

        mentions_delay = define_scorer(name="mentionsDelay", score=delay)

        def ticket(id: str, limit: int) -> ScorerInput[Ticket]:
            return ScorerInput(
                case=Ticket(id=id, max_output_tokens=limit), events=RUN.events, result=RUN.result
            )

        self.assertEqual(within_limit.name, "withinLimit")
        self.assertEqual(await within_limit.score(ticket("t1", 50)), Scored(score=1))
        self.assertEqual(await within_limit.score(ticket("t2", 10)), Scored(score=0))
        self.assertEqual(await mentions_delay.score(given(EvalCase(id="t1"))), Scored(score=1))
        stopped = result_from_events([RunFinished(stop_reason="max_steps")])
        no_text = ScorerInput(case=EvalCase(id="t1"), events=[], result=stopped)
        self.assertEqual(
            await mentions_delay.score(no_text),
            NotScored(not_scored="the run gave no text answer"),
        )
        # A failed run (`run.error`) is still scored: its result carries the error and no output.
        failed_events: list[AgentEvent] = [
            RunStarted(run_id="run-2", agent="help-desk"),
            RunFailed(error=SerializableError(name="Error", message="model unreachable")),
        ]
        failed = ScoredRun(events=failed_events, result=result_from_events(failed_events))
        self.assertEqual(
            failed.result.error, SerializableError(name="Error", message="model unreachable")
        )
        self.assertEqual(
            await mentions_delay.score(given(EvalCase(id="t1"), failed)),
            NotScored(not_scored="the run gave no text answer"),
        )

    async def test_score_outside_range(self) -> None:
        """given a scorer that returns a score outside [0, 1], when it scores a run, then it
        rejects with LugosConfigError, and so does the golden set that uses it
        """
        for score in (-0.1, 1.5, float("nan")):
            broken: Scorer[EvalCase] = define_scorer(
                name="broken", score=lambda input, score=score: Scored(score=score)
            )
            with self.assertRaises(LugosConfigError):
                await broken.score(given(EvalCase(id="q1")))
        percent: Scorer[EvalCase] = define_scorer(
            name="percent", score=lambda input: Scored(score=80)
        )
        with self.assertRaisesRegex(
            LugosConfigError, r"scorer percent returned 80, outside \[0, 1\]"
        ):
            await run_golden_set(
                cases=[EvalCase(id="q1")], run=lambda case, trial: RECORDED, scorers=[percent]
            )

    async def test_name_and_bare_number(self) -> None:
        """given a scorer without a name, or one that returns a bare number, when it is defined
        or scores, then the empty name throws LugosConfigError, the bare number does not
        compile, and compiled anyway it rejects with LugosConfigError (lugos-6v5)
        """
        with self.assertRaises(LugosConfigError):
            define_scorer(name="", score=lambda input: Scored(score=1))

        # pyright refuses a bare number; a value it cannot see, read from JSON, gets through.
        def bare_number(input: ScorerInput[EvalCase]) -> ScoreResult:
            return json.loads("1")

        bare = define_scorer(name="bare", score=bare_number)
        # Run anyway, it fails when it scores, naming the scorer.
        with self.assertRaisesRegex(
            LugosConfigError, r"scorer bare returned 1, not Scored or NotScored"
        ):
            await bare.score(given(EvalCase(id="q1")))
