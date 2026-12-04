# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Statistics over trials (ADR 0014, section 7): per case, then over the suite.

Not-scored trials are left out of n, never counted as 0.
"""

import math
from collections.abc import Callable, Sequence

from .report import SuiteStats, TrialStats, mean

_Z = 1.959964


def _variance(values: Sequence[float]) -> float | None:
    """Return the sample variance (n - 1), or None below two values."""
    if len(values) < 2:
        return None
    centre = mean(values)
    total = 0.0
    for value in values:
        total += (value - centre) ** 2
    return total / (len(values) - 1)


def trial_stats(scores: Sequence[float], pass_at: float) -> TrialStats:
    """Return one scorer over the scored trials of a case; a trial passes at >= `pass_at`."""
    n = len(scores)
    passes = len([score for score in scores if score >= pass_at])
    return TrialStats(
        n=n,
        passes=passes,
        mean=None if n == 0 else mean(scores),
        variance=_variance(scores),
        flaky=0 < passes < n,
    )


def _pass_at(n: int, c: int, k: int) -> float:
    """Return pass@k of one case: 1 - prod over i = n-c+1 .. n of (1 - k/i) (Chen et al., 2021)."""
    miss_all = 1.0
    for i in range(n - c + 1, n + 1):
        miss_all *= 1 - k / i
    return 1 - miss_all


def _pass_hat(n: int, c: int, k: int) -> float:
    """Return pass^k of one case: C(c, k) / C(n, k), the chance that k drawn trials all pass."""
    ratio = 1.0
    for i in range(k):
        ratio *= max(c - i, 0) / (n - i)
    return ratio


def _wilson(passes: int, n: int) -> tuple[float, float]:
    """Return the Wilson score interval at 95 % of `passes` out of `n`."""
    share = passes / n
    z2 = _Z * _Z
    centre = (share + z2 / (2 * n)) / (1 + z2 / n)
    half = (_Z / (1 + z2 / n)) * math.sqrt((share * (1 - share)) / n + z2 / (4 * n * n))
    return centre - half, centre + half


def suite_stats(cases: Sequence[TrialStats], trials: int) -> SuiteStats:
    """Return one scorer over the suite, from each case's trial statistics.

    The mean and standard error are over case means (trials averaged first); the Wilson interval
    comes only with one trial per case.
    """
    scored = [stats for stats in cases if stats.n > 0]
    means = [stats.mean for stats in scored if stats.mean is not None]
    spread = _variance(means)

    def by_k(formula: Callable[[int, int, int], float]) -> tuple[float | None, ...]:
        values: list[float | None] = []
        for k in range(1, trials + 1):
            eligible = [formula(s.n, s.passes, k) for s in cases if s.n >= k]
            values.append(mean(eligible) if eligible else None)
        return tuple(values)

    passing = len([stats for stats in scored if stats.passes > 0])
    return SuiteStats(
        mean=mean(means) if means else None,
        standard_error=None if spread is None else math.sqrt(spread / len(means)),
        wilson=_wilson(passing, len(scored)) if trials == 1 and scored else None,
        pass_at_k=by_k(_pass_at),
        pass_hat_k=by_k(_pass_hat),
    )
