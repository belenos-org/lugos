# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The JSON report of a golden set (ADR 0004, section 5), and its JSON form."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TypeVar

from lugos.core import JsonValue, LugosConfigError, usage_from_json, usage_to_json

from .json import invalid
from .score import NotScored, NotScoredCode, Scored, ScoreResult

_T = TypeVar("_T")


@dataclass(frozen=True, slots=True, kw_only=True)
class TrialScores:
    """The scores of one trial of a case, keyed by scorer name."""

    run_id: str | None = None
    scores: Mapping[str, ScoreResult]


@dataclass(frozen=True, slots=True, kw_only=True)
class TrialStats:
    """One scorer over the trials of a case (ADR 0014, section 7)."""

    n: int
    passes: int
    mean: float | None
    variance: float | None
    flaky: bool


@dataclass(frozen=True, slots=True, kw_only=True)
class CaseScores:
    """The scores of one case, keyed by scorer name, and its trials when there are several."""

    case_id: str
    run_id: str | None = None
    scores: Mapping[str, ScoreResult]
    trials: tuple[TrialScores, ...] | None = None
    stats: Mapping[str, TrialStats] | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class SuiteStats:
    """One scorer over the suite: `pass_at_k[k - 1]` and `pass_hat_k[k - 1]` for k = 1 … trials."""

    mean: float | None
    standard_error: float | None
    wilson: tuple[float, float] | None = None
    pass_at_k: tuple[float | None, ...]
    pass_hat_k: tuple[float | None, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class ScorerSummary:
    """One scorer over the set: the mean of its scored cases (None when none), and the counts."""

    mean: float | None
    scored: int
    not_scored: int


@dataclass(frozen=True, slots=True, kw_only=True)
class GoldenSetReport:
    """The report of a golden set. Not-scored cases are counted apart, never as 0."""

    cases: int
    scorers: Mapping[str, ScorerSummary]
    results: tuple[CaseScores, ...]
    summaries: Mapping[str, ScoreResult] | None = None
    suite: Mapping[str, SuiteStats] | None = None


def check_unique(what: str, names: Sequence[str]) -> None:
    """Raise `LugosConfigError` on a repeated name, which would merge two columns of a report."""
    seen: set[str] = set()
    for name in names:
        if name in seen:
            raise LugosConfigError(f"{what} {name} appears twice")
        seen.add(name)


def mean(values: Sequence[float]) -> float:
    """Return the mean of `values`, summed left to right as the reference sums them.

    Python's `sum` of floats compensates its rounding from 3.12 on; the reference does not.
    """
    total = 0.0
    for value in values:
        total += value
    return total / len(values)


def by_name(record: Mapping[str, _T]) -> list[tuple[str, _T]]:
    """Return the members of `record` sorted by key in UTF-16 code units, as the reference sorts."""
    return sorted(record.items(), key=lambda item: item[0].encode("utf-16-be", "surrogatepass"))


def score_to_json(result: ScoreResult) -> dict[str, JsonValue]:
    """Return `{ score }` or `{ notScored, code? }`, with `explanation`, `label` and `usage`."""
    out: dict[str, JsonValue] = {}
    if isinstance(result, Scored):
        out["score"] = result.score
    else:
        out["notScored"] = result.not_scored
        if result.code is not None:
            out["code"] = result.code
    if result.explanation is not None:
        out["explanation"] = result.explanation
    if result.label is not None:
        out["label"] = result.label
    if result.usage is not None:
        out["usage"] = usage_to_json(result.usage)
    return out


def _scores_json(scores: Mapping[str, ScoreResult]) -> JsonValue:
    return {name: score_to_json(result) for name, result in scores.items()}


def build_report(scorers: Sequence[str], results: Sequence[CaseScores]) -> GoldenSetReport:
    """Return the report of `results`, scored by the scorers named `scorers`.

    Each scorer's mean is over its scored cases only; not-scored cases are counted apart.
    """
    summaries: dict[str, ScorerSummary] = {}
    for name in scorers:
        scores = [s.score for r in results if isinstance(s := r.scores.get(name), Scored)]
        summaries[name] = ScorerSummary(
            mean=mean(scores) if scores else None,
            scored=len(scores),
            not_scored=len(results) - len(scores),
        )
    return GoldenSetReport(cases=len(results), scorers=summaries, results=tuple(results))


def report_to_json(report: GoldenSetReport) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a report; optional members are left out when absent."""
    results: list[JsonValue] = []
    for case in report.results:
        item: dict[str, JsonValue] = {"caseId": case.case_id}
        if case.run_id is not None:
            item["runId"] = case.run_id
        item["scores"] = _scores_json(case.scores)
        if case.trials is not None:
            item["trials"] = [_trial_json(trial) for trial in case.trials]
        if case.stats is not None:
            item["stats"] = {name: _stats_json(s) for name, s in case.stats.items()}
        results.append(item)
    out: dict[str, JsonValue] = {
        "cases": report.cases,
        "scorers": {name: _summary_json(s) for name, s in report.scorers.items()},
        "results": results,
    }
    if report.summaries is not None:
        out["summaries"] = _scores_json(report.summaries)
    if report.suite is not None:
        out["suite"] = {name: _suite_to_json(stats) for name, stats in report.suite.items()}
    return out


def _trial_json(trial: TrialScores) -> JsonValue:
    out: dict[str, JsonValue] = {} if trial.run_id is None else {"runId": trial.run_id}
    out["scores"] = _scores_json(trial.scores)
    return out


def _summary_json(summary: ScorerSummary) -> JsonValue:
    out: dict[str, JsonValue] = {"mean": summary.mean, "scored": summary.scored}
    out["notScored"] = summary.not_scored
    return out


def _stats_json(stats: TrialStats) -> JsonValue:
    out: dict[str, JsonValue] = {"n": stats.n, "passes": stats.passes, "mean": stats.mean}
    out["variance"] = stats.variance
    out["flaky"] = stats.flaky
    return out


def _suite_to_json(stats: SuiteStats) -> JsonValue:
    out: dict[str, JsonValue] = {"mean": stats.mean, "standardError": stats.standard_error}
    if stats.wilson is not None:
        out["wilson"] = [*stats.wilson]
    at_k: list[JsonValue] = [*stats.pass_at_k]
    hat_k: list[JsonValue] = [*stats.pass_hat_k]
    out["passAtK"], out["passHatK"] = at_k, hat_k
    return out


def _object(value: JsonValue, where: str) -> dict[str, JsonValue]:
    if not isinstance(value, dict):
        raise invalid(where, "an object")
    return value


def _text(item: dict[str, JsonValue], key: str, where: str, optional: bool = False) -> str | None:
    value = item.get(key)
    if isinstance(value, str) or (optional and key not in item):
        return value if isinstance(value, str) else None
    raise invalid(f"{where}.{key}", "a string")


def _number(item: dict[str, JsonValue], key: str, where: str, null: bool = False) -> float | None:
    value = item.get(key)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value
    if null and key in item and value is None:
        return None
    raise invalid(f"{where}.{key}", "a number or null" if null else "a number")


def _count(item: dict[str, JsonValue], key: str, where: str) -> int:
    value = _number(item, key, where)
    if not isinstance(value, int):
        raise invalid(f"{where}.{key}", "an integer")
    return value


def _list(item: dict[str, JsonValue], key: str, where: str) -> list[JsonValue]:
    value = item.get(key)
    if not isinstance(value, list):
        raise invalid(f"{where}.{key}", "an array")
    return value


_CODES: tuple[NotScoredCode, ...] = (
    "not_applicable",
    "output_invalid",
    "judge_failed",
    "scorer_failed",
)


def score_from_json(value: JsonValue, where: str = "score") -> ScoreResult:
    """Read `{ score }` or `{ notScored, code? }`; another form raises `wire_invalid`."""
    item = _object(value, where)
    usage = usage_from_json(item["usage"]) if "usage" in item else None
    explanation = _text(item, "explanation", where, optional=True)
    label = _text(item, "label", where, optional=True)
    if "score" in item:
        score = _number(item, "score", where)
        assert score is not None
        return Scored(score=score, explanation=explanation, label=label, usage=usage)
    code: NotScoredCode | None = next((c for c in _CODES if c == item.get("code")), None)
    if "code" in item and code is None:
        raise invalid(f"{where}.code", "a not-scored code")
    reason = _text(item, "notScored", where)
    assert reason is not None
    return NotScored(
        not_scored=reason, code=code, explanation=explanation, label=label, usage=usage
    )


def _scores(item: dict[str, JsonValue], key: str, where: str) -> dict[str, ScoreResult]:
    scores = _object(item.get(key), f"{where}.{key}")
    return {name: score_from_json(each, f"{where}.{key}.{name}") for name, each in scores.items()}


def _stats(value: JsonValue, where: str) -> TrialStats:
    item = _object(value, where)
    flaky = item.get("flaky")
    if not isinstance(flaky, bool):
        raise invalid(f"{where}.flaky", "a boolean")
    return TrialStats(
        n=_count(item, "n", where),
        passes=_count(item, "passes", where),
        mean=_number(item, "mean", where, null=True),
        variance=_number(item, "variance", where, null=True),
        flaky=flaky,
    )


def _case(value: JsonValue, where: str) -> CaseScores:
    item = _object(value, where)
    trials = None
    if "trials" in item:
        trials = tuple(
            TrialScores(
                run_id=_text(_object(each, at), "runId", at, optional=True),
                scores=_scores(_object(each, at), "scores", at),
            )
            for at, each in (
                (f"{where}.trials[{i}]", t) for i, t in enumerate(_list(item, "trials", where))
            )
        )
    stats = None
    if "stats" in item:
        found = _object(item["stats"], f"{where}.stats")
        stats = {name: _stats(each, f"{where}.stats.{name}") for name, each in found.items()}
    case_id = _text(item, "caseId", where)
    assert case_id is not None
    return CaseScores(
        case_id=case_id,
        run_id=_text(item, "runId", where, optional=True),
        scores=_scores(item, "scores", where),
        trials=trials,
        stats=stats,
    )


def _numbers(item: dict[str, JsonValue], key: str, where: str) -> tuple[float | None, ...]:
    values = _list(item, key, where)
    return tuple(_number({"_": each}, "_", f"{where}.{key}", null=True) for each in values)


def _suite(value: JsonValue, where: str) -> SuiteStats:
    item = _object(value, where)
    wilson = None
    if "wilson" in item:
        bounds = _numbers(item, "wilson", where)
        if len(bounds) != 2 or bounds[0] is None or bounds[1] is None:
            raise invalid(f"{where}.wilson", "two numbers")
        wilson = (bounds[0], bounds[1])
    return SuiteStats(
        mean=_number(item, "mean", where, null=True),
        standard_error=_number(item, "standardError", where, null=True),
        wilson=wilson,
        pass_at_k=_numbers(item, "passAtK", where),
        pass_hat_k=_numbers(item, "passHatK", where),
    )


def report_from_json(value: JsonValue) -> GoldenSetReport:
    """Read a report from its JSON form; another form raises `LugosError` `wire_invalid`."""
    item = _object(value, "report")
    scorers: dict[str, ScorerSummary] = {}
    for name, each in _object(item.get("scorers"), "report.scorers").items():
        at = f"report.scorers.{name}"
        summary = _object(each, at)
        scorers[name] = ScorerSummary(
            mean=_number(summary, "mean", at, null=True),
            scored=_count(summary, "scored", at),
            not_scored=_count(summary, "notScored", at),
        )
    results = _list(item, "results", "report")
    suite = None
    if "suite" in item:
        found = _object(item["suite"], "report.suite")
        suite = {name: _suite(each, f"report.suite.{name}") for name, each in found.items()}
    return GoldenSetReport(
        cases=_count(item, "cases", "report"),
        scorers=scorers,
        results=tuple(_case(each, f"report.results[{i}]") for i, each in enumerate(results)),
        summaries=_scores(item, "summaries", "report") if "summaries" in item else None,
        suite=suite,
    )
