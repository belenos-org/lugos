# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Comparing two golden-set reports (ADR 0014, section 8).

Cases are paired by id and scorers by name; an exact sign test, and a bootstrap interval only
with the caller's randomness.
"""

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass

from lugos.core import LugosConfigError

from .markdown import cell, fixed
from .report import GoldenSetReport, by_name, mean
from .score import Scored


@dataclass(frozen=True, slots=True, kw_only=True)
class ScorerComparison:
    """One scorer over the cases scored in both reports.

    The mean difference (candidate - base), the cases improved and regressed, the two-sided
    sign-test p-value and, on request, a bootstrap interval.
    """

    pairs: int
    mean_difference: float | None
    improved: tuple[str, ...]
    regressed: tuple[str, ...]
    sign_test_p: float
    interval: tuple[float, float] | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Unpaired:
    """Ids or names found in the base report only, and in the candidate only."""

    base: tuple[str, ...]
    candidate: tuple[str, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class ReportComparison:
    """The comparison per scorer, and the case ids and scorer names found in one report only."""

    scorers: Mapping[str, ScorerComparison]
    unpaired_cases: Unpaired
    unpaired_scorers: Unpaired


def _sign_test(up: int, down: int) -> float:
    """Return p = min(1, 2 * sum over i <= min(m+, m-) of C(m, i) / 2^m), 1 with no discordance.

    The terms are summed in log space: 0.5 ** m underflows to 0 past m = 1,074.
    """
    m = up + down
    log = -m * math.log(2)
    tail = 0.0
    for i in range(min(up, down) + 1):
        tail += math.exp(log)
        log += math.log((m - i) / (i + 1))
    return 1 if m == 0 else min(1, 2 * tail)


def _bootstrap(
    differences: Sequence[float], random: Callable[[], float], resamples: int, level: float
) -> tuple[float, float]:
    """Return the nearest-rank percentile interval of `resamples` bootstrap means."""
    means: list[float] = []
    for _ in range(resamples):
        drawn: list[float] = []
        for _ in differences:
            r = random()
            if not 0 <= r < 1:
                raise LugosConfigError(f"random returned {r}, outside [0, 1)")
            drawn.append(differences[math.floor(r * len(differences))])
        means.append(mean(drawn))
    means.sort()

    def rank(share: float) -> float:
        return means[min(max(math.ceil(resamples * share), 1), resamples) - 1]

    return rank((1 - level) / 2), rank((1 + level) / 2)


def _names(report: GoldenSetReport) -> dict[str, None]:
    """Return the scorer names of a report's cases, in first-seen order."""
    return {name: None for result in report.results for name in result.scores}


def _sides(base: Mapping[str, None], candidate: Mapping[str, None]) -> Unpaired:
    return Unpaired(
        base=tuple(key for key in base if key not in candidate),
        candidate=tuple(key for key in candidate if key not in base),
    )


def compare_reports(
    base: GoldenSetReport,
    candidate: GoldenSetReport,
    *,
    random: Callable[[], float] | None = None,
    resamples: int | None = None,
    level: float = 0.95,
) -> ReportComparison:
    """Compare `candidate` with `base`; with trials, the case scores are the case means.

    `random` returns values in [0, 1); with `resamples`, it gives a bootstrap interval at
    `level`. A `resamples` that is not a positive integer, or a `level` outside (0, 1), raises
    `LugosConfigError`.
    """
    count = 1 if resamples is None else resamples
    if count < 1 or not 0 < level < 1:
        raise LugosConfigError("resamples must be a positive integer and level in (0, 1)")
    theirs = {result.case_id: result.scores for result in candidate.results}
    base_names, candidate_names = _names(base), _names(candidate)
    scorers: dict[str, ScorerComparison] = {}
    shared = [name for name, _ in by_name(base_names) if name in candidate_names]
    for scorer in shared:
        differences: list[float] = []
        improved: list[str] = []
        regressed: list[str] = []
        for result in base.results:
            before = result.scores.get(scorer)
            after = theirs.get(result.case_id, {}).get(scorer)
            if not isinstance(before, Scored) or not isinstance(after, Scored):
                continue
            difference = after.score - before.score
            differences.append(difference)
            if difference > 0:
                improved.append(result.case_id)
            if difference < 0:
                regressed.append(result.case_id)
        interval = None
        if random is not None and resamples is not None and differences:
            interval = _bootstrap(differences, random, count, level)
        scorers[scorer] = ScorerComparison(
            pairs=len(differences),
            mean_difference=mean(differences) if differences else None,
            improved=tuple(improved),
            regressed=tuple(regressed),
            sign_test_p=_sign_test(len(improved), len(regressed)),
            interval=interval,
        )
    return ReportComparison(
        scorers=scorers,
        unpaired_cases=_sides(
            {r.case_id: None for r in base.results}, {r.case_id: None for r in candidate.results}
        ),
        unpaired_scorers=_sides(base_names, candidate_names),
    )


def _decimals(value: float | None, digits: int) -> str:
    return "—" if value is None else fixed(value, digits)


def format_comparison(comparison: ReportComparison) -> str:
    """Render a comparison as Markdown: one row per scorer, sorted by name, then unpaired ids."""
    lines = [
        "# Report comparison",
        "",
        "| Scorer | Pairs | Mean difference | Improved | Regressed | Sign test p | Interval |",
        "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
    ]
    for name, c in by_name(comparison.scorers):
        interval = (
            "—"
            if c.interval is None
            else (f"[{_decimals(c.interval[0], 3)}, {_decimals(c.interval[1], 3)}]")
        )
        cells = [cell(name), f"{c.pairs}", _decimals(c.mean_difference, 3)]
        cells += [f"{len(c.improved)}", f"{len(c.regressed)}", _decimals(c.sign_test_p, 4)]
        lines.append(f"| {' | '.join([*cells, interval])} |")
    lines.append("")
    for what, unpaired in (
        ("cases", comparison.unpaired_cases),
        ("scorers", comparison.unpaired_scorers),
    ):
        base = ", ".join(unpaired.base) or "none"
        candidate = ", ".join(unpaired.candidate) or "none"
        lines.append(f"Unpaired {what}: base {base}; candidate {candidate}.")
    return "\n".join([*lines, ""])
