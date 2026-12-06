# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/trials.test.ts
"""Trials, concurrency, errors and summaries of run_golden_set (ADR 0014, sections 7 and 10).

FR-EVL13 to FR-EVL15 and FR-EVL23. The statistics are checked against the reference values of
ADR 0014, section 7, written here as constants and never computed by the code under test.
"""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Iterator, Mapping, Sequence

from lugos.core import (
    AgentEvent,
    Budget,
    FinishPart,
    FinishReason,
    LugosConfigError,
    RunFinished,
    RunStarted,
    TextDeltaPart,
    define_agent,
)
from lugos.evals import (
    CaseScores,
    EvalCase,
    NotScored,
    Scored,
    Scorer,
    ScoreResult,
    ScorerInput,
    SummaryInput,
    SummaryScorer,
    ThresholdCheck,
    TrialStats,
    check_thresholds,
    define_scorer,
    define_summary_scorer,
    format_report,
    run_golden_set,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

# Reference values of ADR 0014, section 7.
PASS_AT_2_N5_C2 = 0.7
PASS_HAT_2_N5_C2 = 0.1
WILSON_8_OF_10 = (0.4902, 0.9433)
VARIANCE_1011 = (0.75, 0.25)
SE_OF_1_05_0 = (0.5, 0.288675)


def recorded(case: EvalCase, trial: int = 0) -> Iterator[AgentEvent]:
    """Yield a recorded run whose output names its case and trial."""
    yield RunStarted(run_id=f"{case.id}-{trial}", agent="a")
    yield RunFinished(stop_reason="end", output=f"{case.id}:{trial}")


def table_scorer(table: Mapping[str, Sequence[float | None]]) -> Scorer[EvalCase]:
    """Return a scorer reading each trial's score from a table; None means not scored."""

    def score(input: ScorerInput[EvalCase]) -> ScoreResult:
        case_id, trial = str(input.result.output).split(":")
        scores = table.get(case_id, ())
        value = scores[int(trial)] if int(trial) < len(scores) else None
        return (
            NotScored(not_scored=f"no score for {case_id}")
            if value is None
            else Scored(score=value)
        )

    return define_scorer(name="quality", score=score)


def cases_of(*ids: str) -> list[EvalCase]:
    """Return a case per id."""
    return [EvalCase(id=id) for id in ids]


async def after(ticks: int) -> None:
    """Wait `ticks` turns of the event loop, so runs can finish in any chosen order."""
    for _ in range(ticks):
        await asyncio.sleep(0)


class TrialsTest(OfflineAsyncTestCase):
    """FR-EVL13."""

    async def test_statistics(self) -> None:
        """FR-EVL13: given runGoldenSet with trials 5, when it runs, then each case runs 5 times
        and the per-case and suite statistics equal the reference values; trials 1 passed
        explicitly gives a Wilson interval, more trials none, and no option no suite
        """
        runs: list[str] = []

        def counted(case: EvalCase, trial: int) -> Iterator[AgentEvent]:
            runs.append(f"{case.id}:{trial}")
            return recorded(case, trial)

        pass_at = await run_golden_set(
            cases=cases_of("a"),
            run=counted,
            scorers=[table_scorer({"a": [1, 1, 0, 0, 0]})],
            trials=5,
        )
        self.assertEqual(runs, ["a:0", "a:1", "a:2", "a:3", "a:4"])
        assert pass_at.suite is not None
        suite_a = pass_at.suite["quality"]
        self.assertAlmostEqual(suite_a.pass_at_k[1] or 0, PASS_AT_2_N5_C2, places=12)
        self.assertAlmostEqual(suite_a.pass_hat_k[1] or 0, PASS_HAT_2_N5_C2, places=12)
        self.assertEqual(len(suite_a.pass_at_k), 5)
        self.assertIsNone(suite_a.wilson)
        self.assertEqual(len(pass_at.results[0].trials or ()), 5)

        per_case = await run_golden_set(
            cases=cases_of("b", "c"),
            run=recorded,
            scorers=[table_scorer({"b": [1, 0, 1, 1, None], "c": [None] * 5})],
            trials=5,
        )
        b, c = per_case.results
        mean, variance = VARIANCE_1011
        self.assertEqual(
            (b.stats or {}).get("quality"),
            TrialStats(n=4, passes=3, mean=mean, variance=variance, flaky=True),
        )
        self.assertEqual(b.scores["quality"], Scored(score=mean))
        self.assertEqual(
            (c.stats or {}).get("quality"),
            TrialStats(n=0, passes=0, mean=None, variance=None, flaky=False),
        )
        # A case whose trials are all not scored keeps its last trial's result.
        self.assertEqual(c.scores["quality"], NotScored(not_scored="no score for c"))
        # pass@5 needs a case with 5 scored trials: b has 4 and c none.
        assert per_case.suite is not None
        self.assertIsNone(per_case.suite["quality"].pass_at_k[4])

        suite = await run_golden_set(
            cases=cases_of("x", "y", "z"),
            run=recorded,
            scorers=[table_scorer({"x": [1, 1], "y": [1, 0], "z": [0, 0]})],
            trials=2,
        )
        assert suite.suite is not None
        self.assertAlmostEqual(suite.suite["quality"].mean or 0, SE_OF_1_05_0[0], places=12)
        self.assertAlmostEqual(suite.suite["quality"].standard_error or 0, SE_OF_1_05_0[1], 6)

        ten = cases_of(*(f"q{index}" for index in range(10)))
        table = {case.id: [1 if index < 8 else 0] for index, case in enumerate(ten)}
        wilson = await run_golden_set(
            cases=ten, run=recorded, scorers=[table_scorer(table)], trials=1
        )
        assert wilson.suite is not None
        low, high = wilson.suite["quality"].wilson or (0, 0)
        self.assertAlmostEqual(low, WILSON_8_OF_10[0], places=4)
        self.assertAlmostEqual(high, WILSON_8_OF_10[1], places=4)

        plain = await run_golden_set(cases=ten, run=recorded, scorers=[table_scorer({})])
        self.assertIsNone(plain.suite)
        self.assertEqual(
            plain.results[0],
            CaseScores(case_id="q0", scores={"quality": NotScored(not_scored="no score for q0")}),
        )


class ConcurrencyTest(OfflineAsyncTestCase):
    """FR-EVL14."""

    async def test_same_report_at_any_concurrency(self) -> None:
        """FR-EVL14: given the same golden set with concurrency 4 and 16, runs finishing in
        reverse order and an id source per case, with runIds, when it runs, then the reports are
        deep-equal to concurrency 1 and at most concurrency runs or scorings are in flight
        """
        cases = cases_of(*(f"case-{index}" for index in range(10)))
        in_flight = 0
        most = 0

        async def slow_agent(case: EvalCase, trial: int) -> AsyncIterator[AgentEvent]:
            nonlocal in_flight, most
            in_flight += 1
            most = max(most, in_flight)
            agent = define_agent(
                name="help-desk",
                model=fake_model(
                    [
                        [
                            TextDeltaPart(delta=f"answer to {case.id}"),
                            FinishPart(finish_reason=FinishReason(unified="stop")),
                        ]
                    ]
                ),
                budget=Budget(max_steps=1),
                clock=fixed_clock(0),
                ids=sequential_ids(case.id),
            )
            # The first case waits longest, so the runs finish in reverse order.
            await after(200 - 20 * int(case.id[5:]))
            async for event in agent.run(case.id):
                yield event

        async def settle(input: ScorerInput[EvalCase]) -> ScoreResult:
            nonlocal in_flight
            await after(3)
            in_flight -= 1
            return Scored(score=1 if str(input.result.output).endswith("0") else 0.5)

        settled = define_scorer(name="settled", score=settle)

        async def report_at(concurrency: int) -> tuple[object, int]:
            nonlocal most
            most = 0
            report = await run_golden_set(
                cases=cases,
                run=slow_agent,
                scorers=[settled],
                concurrency=concurrency,
                run_ids=True,
            )
            return report, most

        one, one_most = await report_at(1)
        four, four_most = await report_at(4)
        sixteen, sixteen_most = await report_at(16)

        first = await run_golden_set(
            cases=cases[:1], run=slow_agent, scorers=[settled], run_ids=True
        )
        self.assertEqual(first.results[0].run_id, "case-01")
        self.assertEqual(four, one)
        self.assertEqual(sixteen, one)
        self.assertEqual([one_most, four_most, sixteen_most], [1, 4, 10])


def fragile(error: Exception) -> Scorer[EvalCase]:
    """Return a raw scorer that raises `error` synchronously on case `a`."""

    async def one() -> ScoreResult:
        return Scored(score=1)

    def score(input: ScorerInput[EvalCase]) -> Awaitable[ScoreResult]:
        if input.case.id == "a":
            raise error
        return one()

    return Scorer(name="fragile", score=score)


class ErrorsTest(OfflineAsyncTestCase):
    """FR-EVL15."""

    async def test_errors(self) -> None:
        """FR-EVL15: given a raw scorer that throws an Error, then a LugosConfigError, then a run
        whose iterable throws, when runGoldenSet runs, then the first case is not scored with
        scorer_failed and the others are scored, and the other two reject after the in-flight
        runs settle
        """
        cases = cases_of("a", "b", "c")

        report = await run_golden_set(
            cases=cases, run=recorded, scorers=[fragile(RuntimeError("boom"))]
        )
        self.assertEqual(
            [result.scores["fragile"] for result in report.results],
            [NotScored(not_scored="boom", code="scorer_failed"), Scored(score=1), Scored(score=1)],
        )

        log: list[str] = []

        async def logged(case: EvalCase, trial: int) -> AsyncIterator[AgentEvent]:
            await after(0 if case.id == "a" else 50)
            for event in recorded(case):
                yield event
            log.append(f"end {case.id}")

        with self.assertRaises(LugosConfigError):
            try:
                await run_golden_set(
                    cases=cases,
                    run=logged,
                    scorers=[fragile(LugosConfigError("bad scorer"))],
                    concurrency=3,
                )
            finally:
                log.append("rejected")
        self.assertEqual(log, ["end a", "end b", "end c", "rejected"])

        log.clear()

        async def breaking(case: EvalCase, trial: int) -> AsyncIterator[AgentEvent]:
            if case.id == "a":
                raise RuntimeError("stream lost")
            async for event in logged(case, trial):
                yield event

        with self.assertRaisesRegex(RuntimeError, "stream lost"):
            try:
                await run_golden_set(
                    cases=cases,
                    run=breaking,
                    scorers=[fragile(RuntimeError("x"))],
                    concurrency=3,
                )
            finally:
                log.append("rejected")
        self.assertEqual(log, ["end b", "end c", "rejected"])


class SummariesTest(OfflineAsyncTestCase):
    """FR-EVL23."""

    async def test_summaries(self) -> None:
        """FR-EVL23: given a summary scorer, then one named like a scorer, when runGoldenSet,
        formatReport and checkThresholds run, then its value is in report.summaries, the
        Markdown and the threshold check, and a shared name throws LugosConfigError when the run
        starts
        """

        def share(runs: Sequence[SummaryInput[EvalCase]]) -> ScoreResult:
            passed = [run for run in runs if run.scores.get("quality") == Scored(score=1)]
            return Scored(score=len(passed) / len(runs))

        accuracy = define_summary_scorer(name="accuracy", score=share)
        scorers = [table_scorer({"a": [1], "b": [1], "c": [0]})]

        report = await run_golden_set(
            cases=cases_of("a", "b", "c"),
            run=recorded,
            scorers=scorers,
            summary_scorers=[accuracy],
        )

        self.assertEqual(report.summaries, {"accuracy": Scored(score=2 / 3)})
        self.assertIn(
            "## Summaries\n\n| Summary | Score |\n| --- | ---: |\n| accuracy | 0.667 |\n",
            format_report(report),
        )
        self.assertEqual(
            check_thresholds(report, {"accuracy": 0.9}),
            (ThresholdCheck(scorer="accuracy", minimum=0.9, mean=2 / 3, passed=False),),
        )
        runs = 0

        def counted(case: EvalCase, trial: int) -> Iterator[AgentEvent]:
            nonlocal runs
            runs += 1
            return recorded(case)

        named: SummaryScorer[EvalCase] = define_summary_scorer(
            name="quality", score=lambda runs: Scored(score=1)
        )
        with self.assertRaises(LugosConfigError):
            await run_golden_set(
                cases=cases_of("a", "b", "c"),
                run=counted,
                scorers=scorers,
                summary_scorers=[named],
            )
        self.assertEqual(runs, 0)
