# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Runs a golden set and reports its scores (ADR 0004, section 5; ADR 0014, section 7).

Runs are kept by index, so the report is the same for every `concurrency`; with no new option it
is exactly the 0.9.0 report.
"""

import asyncio
from collections.abc import AsyncIterable, Awaitable, Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Generic, TypeVar

from lugos.core import AgentEvent, LugosConfigError, RunStarted, result_from_events

from .._domain.report import (
    CaseScores,
    GoldenSetReport,
    TrialScores,
    TrialStats,
    build_report,
    check_unique,
)
from .._domain.score import (
    EvalCase,
    NotScored,
    Scored,
    ScoreResult,
    ScorerInput,
    check_name,
    check_score,
)
from .._domain.stats import suite_stats, trial_stats
from .scorers import Scorer

Case = TypeVar("Case", bound=EvalCase)
Case_co = TypeVar("Case_co", bound=EvalCase, covariant=True)
Case_contra = TypeVar("Case_contra", bound=EvalCase, contravariant=True)


@dataclass(frozen=True, slots=True, kw_only=True)
class SummaryInput(ScorerInput[Case_co]):
    """What a summary scorer receives for each run: the scorer input and the run's scores."""

    scores: Mapping[str, ScoreResult]


@dataclass(frozen=True, slots=True, kw_only=True)
class SummaryScorer(Generic[Case_contra]):
    """A named scorer over every run of the golden set, in case then trial order."""

    name: str
    score: Callable[[Sequence[SummaryInput[Case_contra]]], Awaitable[ScoreResult]]


def define_summary_scorer(
    *,
    name: str,
    score: Callable[[Sequence[SummaryInput[Case]]], ScoreResult | Awaitable[ScoreResult]],
) -> SummaryScorer[Case]:
    """Define a summary scorer; a score outside [0, 1] raises `LugosConfigError`."""
    checked = check_name(name)

    async def scored(runs: Sequence[SummaryInput[Case]]) -> ScoreResult:
        result = score(runs)
        return check_score(checked, await result if isinstance(result, Awaitable) else result)

    return SummaryScorer(name=checked, score=scored)


async def _pool(count: int, width: int, work: Callable[[int], Awaitable[None]]) -> None:
    """Run `work` on indices 0 … count - 1, at most `width` at once.

    The first failure is raised once the work in flight has settled; no new work starts after it.
    """
    next_index = 0
    failure: list[Exception] = []

    async def worker() -> None:
        nonlocal next_index
        while not failure and next_index < count:
            index = next_index
            next_index += 1
            try:
                # One turn of the loop, so that every worker holds work before any can fail.
                await asyncio.sleep(0)
                await work(index)
            except Exception as error:
                failure.append(error)

    await asyncio.gather(*(worker() for _ in range(min(width, count))))
    if failure:
        raise failure[0]


_Input = TypeVar("_Input")


async def _score_safely(
    score: Callable[[_Input], Awaitable[ScoreResult]], input: _Input
) -> ScoreResult:
    """Score; an `Exception` gives `scorer_failed`, a `LugosConfigError` is raised."""
    try:
        return await score(input)
    except LugosConfigError:
        raise
    except Exception as error:
        return NotScored(not_scored=str(error), code="scorer_failed")


def _check_count(what: str, value: int) -> int:
    if isinstance(value, bool) or value < 1:
        raise LugosConfigError(f"{what} must be an integer of at least 1, not {value}")
    return value


async def run_golden_set(
    *,
    cases: Sequence[Case],
    run: Callable[[Case, int], AsyncIterable[AgentEvent] | Iterable[AgentEvent]],
    scorers: Sequence[Scorer[Case]],
    summary_scorers: Sequence[SummaryScorer[Case]] | None = None,
    trials: int | None = None,
    pass_at: float | None = None,
    concurrency: int = 1,
    run_ids: bool = False,
) -> GoldenSetReport:
    """Run each case `trials` times (default 1), fold its result and score it with every scorer.

    `run(case, trial)` gives a run's events: an agent's run handle, or recorded events. A trial
    passes at a score of at least `pass_at` (default 1); at most `concurrency` runs or scorings
    are in flight; `run_ids` copies each run's id into the report. Repeated case ids or scorer
    names, and invalid options, raise `LugosConfigError` before any run.
    """
    names = [scorer.name for scorer in scorers]
    summaries = summary_scorers or ()
    check_unique("scorer", [*names, *(summary.name for summary in summaries)])
    check_unique("case", [case.id for case in cases])
    count = _check_count("trials", 1 if trials is None else trials)
    width = _check_count("concurrency", concurrency)
    passing = 1 if pass_at is None else pass_at
    if not 0 <= passing <= 1:
        raise LugosConfigError(f"passAt {passing} is outside [0, 1]")

    runs: dict[int, tuple[SummaryInput[Case], str | None]] = {}

    async def one(index: int) -> None:
        case = cases[index // count]
        events: list[AgentEvent] = []
        given = run(case, index % count)
        if isinstance(given, AsyncIterable):
            events.extend([event async for event in given])
        else:
            events.extend(given)
        input = ScorerInput(case=case, events=events, result=result_from_events(events))
        scores = {scorer.name: await _score_safely(scorer.score, input) for scorer in scorers}
        started = next((e for e in events if isinstance(e, RunStarted)), None)
        run_id = started.run_id if run_ids and started is not None else None
        runs[index] = (
            SummaryInput(case=case, events=events, result=input.result, scores=scores),
            run_id,
        )

    await _pool(len(cases) * count, width, one)

    suite: dict[str, list[TrialStats]] = {name: [] for name in names}
    results: list[CaseScores] = []
    for case_index, case in enumerate(cases):
        own = [runs[case_index * count + trial] for trial in range(count)]
        case_scores: dict[str, ScoreResult] = {}
        stats: dict[str, TrialStats] = {}
        for name in names:
            scored = [s.score for done, _ in own if isinstance(s := done.scores[name], Scored)]
            each = stats[name] = trial_stats(scored, passing)
            suite[name].append(each)
            # The case mean, or when no trial was scored the last trial's result.
            last = own[-1][0].scores[name]
            case_scores[name] = last if each.mean is None else Scored(score=each.mean)
        if count == 1:
            done, run_id = own[0]
            results.append(CaseScores(case_id=case.id, run_id=run_id, scores=done.scores))
            continue
        trial_scores = tuple(TrialScores(run_id=run_id, scores=done.scores) for done, run_id in own)
        results.append(
            CaseScores(case_id=case.id, scores=case_scores, trials=trial_scores, stats=stats)
        )

    report = build_report(names, results)
    every = [done for _, (done, _) in sorted(runs.items())]
    if summary_scorers is not None:
        summarized = {s.name: await _score_safely(s.score, every) for s in summary_scorers}
        report = replace(report, summaries=summarized)
    if trials is not None or pass_at is not None:
        stats_of = {name: suite_stats(suite[name], count) for name in names}
        report = replace(report, suite=stats_of)
    return report
