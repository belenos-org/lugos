# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Agreement between a judge and humans on nominal labels (ADR 0014, sections 5 and 7).

Mapping numeric scores to labels is the caller's choice.
"""

from collections.abc import Sequence
from dataclasses import dataclass

from lugos.core import LugosConfigError

from .report import check_unique


@dataclass(frozen=True, slots=True, kw_only=True)
class LabelPair:
    """One item labelled by the judge and by a human."""

    id: str
    judge: str
    human: str


@dataclass(frozen=True, slots=True, kw_only=True)
class Agreement:
    """Observed agreement, and Cohen's kappa (None when chance agreement is 1)."""

    agreement: float
    kappa: float | None


def _shares(labels: Sequence[str]) -> dict[str, float]:
    counts: dict[str, float] = {}
    for label in labels:
        counts[label] = counts.get(label, 0) + 1 / len(labels)
    return counts


def agreement(pairs: Sequence[LabelPair]) -> Agreement:
    """Return the share of pairs where judge and human agree (p_o), and Cohen's kappa.

    κ = (p_o - p_e) / (1 - p_e), where p_e is the agreement expected by chance from each rater's
    label shares. A repeated id, or no pair, raises `LugosConfigError`.
    """
    if not pairs:
        raise LugosConfigError("agreement needs at least one pair")
    check_unique("pair", [pair.id for pair in pairs])
    observed = len([pair for pair in pairs if pair.judge == pair.human]) / len(pairs)
    human = _shares([pair.human for pair in pairs])
    chance = 0.0
    for label, share in _shares([pair.judge for pair in pairs]).items():
        chance += share * human.get(label, 0)
    # Floating sums can land a hair away from 1; a chance agreement of 1 leaves kappa undefined.
    kappa = None if abs(1 - chance) < 1e-12 else (observed - chance) / (1 - chance)
    return Agreement(agreement=observed, kappa=kappa)
