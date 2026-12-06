# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/run-a-golden-set-and-read-its-report.test.ts
"""Task: run every case of a golden set through the agent and read the JSON report.

This file shows how the report counts scored and not-scored cases, and the mistakes it refuses.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass

from lugos.core import (
    UNSET,
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    LugosConfigError,
    ReportedUsage,
    RunFinished,
    RunHandle,
    RunStarted,
    StepStarted,
    TextDeltaPart,
    define_agent,
)
from lugos.evals import (
    CaseScores,
    EvalCase,
    Expected,
    GoldenSetReport,
    NotScored,
    Scored,
    Scorer,
    ScorerInput,
    ScorerSummary,
    define_scorer,
    report_from_json,
    report_to_json,
    run_golden_set,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids


@dataclass(frozen=True, slots=True, kw_only=True)
class Question(EvalCase):
    """The application's case: an `EvalCase` with its own fields."""

    question: str


CASES = [
    Question(
        id="refund-delay",
        question="When are refunds paid?",
        expected=Expected(output="Within 14 days."),
    ),
    Question(id="opening-hours", question="When do you open?", expected=Expected(output="At 9.")),
    Question(id="office-cat", question="Which colour is the office cat?"),
]

# Stands in for the model under test: one scripted reply per case, offline and deterministic.
REPLIES = {
    "refund-delay": "Within 14 days.",
    "opening-hours": "At 10.",
    "office-cat": "I do not know.",
}


def run_case(case: Question, trial: int = 0) -> RunHandle:
    """Each case gets a fresh agent: `agent.run(...)` is the stream of events read."""
    reply = [
        TextDeltaPart(delta=REPLIES.get(case.id, "")),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=30, output_tokens=6),
        ),
    ]
    return define_agent(
        name="help-desk",
        model=fake_model([reply]),
        budget=Budget(max_steps=2),
        clock=fixed_clock(0),
        ids=sequential_ids(case.id),
    ).run(case.question)


def _exact(input: ScorerInput[Question]) -> Scored | NotScored:
    expected = input.case.expected
    if expected is None or expected.output is UNSET:
        return NotScored(not_scored="no expected answer")
    return Scored(score=1 if input.result.output == expected.output else 0)


# Exact match against the expected answer; a case without an expectation is not scored.
exact_answer = define_scorer(name="exactAnswer", score=_exact)

# A scorer that reads the events of the run: did the agent answer in a single step?
one_step: Scorer[EvalCase] = define_scorer(
    name="oneStep",
    score=lambda input: Scored(
        score=1 if sum(isinstance(e, StepStarted) for e in input.events) == 1 else 0
    ),
)


class RunAGoldenSetTest(OfflineAsyncTestCase):
    """Run a golden set and read its report."""

    async def test_report(self) -> None:
        """given three cases, two of them with an expected answer, when runGoldenSet runs them
        through the agent, then the report gives each scorer its mean over scored cases only,
        counts the not-scored case apart and keeps one row per case in case order
        """
        report = await run_golden_set(cases=CASES, run=run_case, scorers=[exact_answer, one_step])

        self.assertIsInstance(report, GoldenSetReport)
        self.assertEqual(report.cases, 3)
        # exactAnswer: (1 + 0) / 2 scored cases; office-cat is not scored, never counted as 0.
        self.assertEqual(
            report.scorers,
            {
                "exactAnswer": ScorerSummary(mean=0.5, scored=2, not_scored=1),
                "oneStep": ScorerSummary(mean=1, scored=3, not_scored=0),
            },
        )
        self.assertEqual(
            report.results,
            (
                CaseScores(
                    case_id="refund-delay",
                    scores={"exactAnswer": Scored(score=1), "oneStep": Scored(score=1)},
                ),
                CaseScores(
                    case_id="opening-hours",
                    scores={"exactAnswer": Scored(score=0), "oneStep": Scored(score=1)},
                ),
                CaseScores(
                    case_id="office-cat",
                    scores={
                        "exactAnswer": NotScored(not_scored="no expected answer"),
                        "oneStep": Scored(score=1),
                    },
                ),
            ),
        )
        # The report is plain JSON: store it as a build artefact and compare it between versions.
        stored = json.dumps(report_to_json(report))
        self.assertEqual(report_from_json(json.loads(stored)), report)

    async def test_recorded_events(self) -> None:
        """given recorded events instead of a live agent, when runGoldenSet scores them, then
        each scorer receives the case, every event and the RunResult folded from them
        """
        seen: list[tuple[EvalCase, list[type[AgentEvent]], object]] = []

        def recorded(case: EvalCase, trial: int) -> Iterator[AgentEvent]:
            # Any iterable of events works: a list read back from a log, or a generator.
            yield RunStarted(run_id="run-1", agent="help-desk")
            yield RunFinished(stop_reason="end", output="Recorded answer.")

        def look(input: ScorerInput[EvalCase]) -> Scored:
            seen.append((input.case, [type(e) for e in input.events], input.result.output))
            return Scored(score=1)

        report = await run_golden_set(
            cases=[EvalCase(id="q1")],
            run=recorded,
            scorers=[define_scorer(name="recorded", score=look)],
        )

        self.assertEqual(seen, [(EvalCase(id="q1"), [RunStarted, RunFinished], "Recorded answer.")])
        self.assertEqual(report.scorers["recorded"], ScorerSummary(mean=1, scored=1, not_scored=0))

    async def test_mean_is_null(self) -> None:
        """given a scorer that never scores and an empty golden set, when runGoldenSet runs
        them, then the mean is null rather than 0
        """
        never_scored: Scorer[EvalCase] = define_scorer(
            name="judge", score=lambda input: NotScored(not_scored="no judge model")
        )

        unscored = await run_golden_set(cases=CASES, run=run_case, scorers=[never_scored])
        no_case: list[Question] = []
        empty = await run_golden_set(cases=no_case, run=run_case, scorers=[never_scored])

        self.assertEqual(
            unscored.scorers["judge"], ScorerSummary(mean=None, scored=0, not_scored=3)
        )
        self.assertEqual(
            empty,
            GoldenSetReport(
                cases=0,
                scorers={"judge": ScorerSummary(mean=None, scored=0, not_scored=0)},
                results=(),
            ),
        )

    async def test_one_run_at_a_time(self) -> None:
        """given an asynchronous run function, when runGoldenSet runs three cases, then each
        case finishes before the next one starts, so a shared store or a rate-limited model sees
        one run at a time
        """
        log: list[str] = []

        async def slow(case: Question, trial: int) -> AsyncIterator[AgentEvent]:
            log.append(f"start {case.id}")
            # Stands in for a model call or a store read that takes time.
            await asyncio.sleep(0.001)
            async for event in run_case(case):
                yield event
            log.append(f"end {case.id}")

        await run_golden_set(cases=CASES, run=slow, scorers=[one_step])

        self.assertEqual(
            log,
            [
                "start refund-delay",
                "end refund-delay",
                "start opening-hours",
                "end opening-hours",
                "start office-cat",
                "end office-cat",
            ],
        )

    async def test_refuses_repeated_names(self) -> None:
        """given two cases with the same id, or two scorers with the same name, when
        runGoldenSet starts, then it rejects with LugosConfigError before running any case
        """
        runs = 0

        def counted(case: Question, trial: int) -> RunHandle:
            nonlocal runs
            runs += 1
            return run_case(case)

        repeated = Question(id="refund-delay", question="Again?")

        with self.assertRaises(LugosConfigError):
            await run_golden_set(cases=[*CASES, repeated], run=counted, scorers=[exact_answer])
        with self.assertRaisesRegex(LugosConfigError, "scorer exactAnswer appears twice"):
            await run_golden_set(cases=CASES, run=counted, scorers=[exact_answer, exact_answer])
        self.assertEqual(runs, 0)
