# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Checks a golden-set report against minimum means (ADR 0007, section 5).

It returns values: failing a CI job on them is the caller's script.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

from lugos.core import LugosConfigError

from .report import GoldenSetReport, by_name
from .score import Scored

_NONE: Literal["no scored case"] = "no scored case"


@dataclass(frozen=True, slots=True, kw_only=True)
class ThresholdCheck:
    """One scorer's threshold: its mean over scored cases, the minimum, and whether it is met.

    A scorer with no scored case has `mean` None, never passes, and has `reason`
    `"no scored case"`.
    """

    scorer: str
    minimum: float
    mean: float | None
    passed: bool
    reason: Literal["no scored case"] | None = None


def check_thresholds(
    report: GoldenSetReport, thresholds: Mapping[str, float]
) -> tuple[ThresholdCheck, ...]:
    """Check each `{scorer: minimum}` against the report's means, sorted by scorer name.

    Not-scored cases never count as 0. A threshold naming a scorer the report lacks raises
    `LugosConfigError`.
    """
    # Summary scorers share the scorers' key space: their score is their mean.
    means = {name: summary.mean for name, summary in report.scorers.items()}
    for name, result in (report.summaries or {}).items():
        means[name] = result.score if isinstance(result, Scored) else None
    checks: list[ThresholdCheck] = []
    for scorer, minimum in by_name(thresholds):
        if scorer not in means:
            raise LugosConfigError(f"threshold for unknown scorer {scorer}")
        mean = means[scorer]
        checks.append(
            ThresholdCheck(scorer=scorer, minimum=minimum, mean=None, passed=False, reason=_NONE)
            if mean is None
            else ThresholdCheck(scorer=scorer, minimum=minimum, mean=mean, passed=mean >= minimum)
        )
    return tuple(checks)
