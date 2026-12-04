# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The scorer type and the built-in scorers (ADR 0004, section 5)."""

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Generic, TypeVar

from lugos.core import LugosConfigError

from .._domain.score import EvalCase, ScoredRun, ScoreResult, ScorerInput
from .._domain.scorers import (
    CitedAccessor,
    Forbidden,
    score_abstention,
    score_citations,
    score_forbidden,
)
from .._domain.trajectory import ArgsMode, ArgsRule, TrajectoryOrder, score_trajectory

Case_contra = TypeVar("Case_contra", bound=EvalCase, contravariant=True)
"""The case type a scorer reads."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Scorer(Generic[Case_contra]):
    """A named scorer. `score` scores one run of a case, or reports it as not scored."""

    name: str
    score: Callable[[ScorerInput[Case_contra]], Awaitable[ScoreResult]]


def _scorer(name: str, score: Callable[[ScorerInput[EvalCase]], ScoreResult]) -> Scorer[EvalCase]:
    """Return a built-in scorer of the synchronous score function `score`."""

    async def scored(input: ScorerInput[EvalCase]) -> ScoreResult:
        return score(input)

    return Scorer(name=name, score=scored)


def trajectory_match(
    order: TrajectoryOrder,
    *,
    args: ArgsMode = "exact",
    tools: Mapping[str, ArgsRule] | None = None,
) -> Scorer[EvalCase]:
    """Score 1 when the run's tool calls match the case's expected trajectory, else 0.

    `args` compares each tool call's arguments; a rule in `tools`, keyed by tool name, wins over
    it. A case without an expected trajectory is not scored, with code `not_applicable`.
    """
    rules: dict[str, ArgsRule] = dict(tools or {})
    return _scorer("trajectoryMatch", lambda input: score_trajectory(input, order, args, rules))


def abstained_correctly(*, abstained: Callable[[ScoredRun], bool]) -> Scorer[EvalCase]:
    """Score 1 when the caller's `abstained(run)` matches the case's `should_abstain`.

    A case without `should_abstain` is not scored.
    """
    return _scorer("abstainedCorrectly", lambda input: score_abstention(input, abstained))


def citations_in_context(*, cited: CitedAccessor, tool: str | None = None) -> Scorer[EvalCase]:
    """Score the share of cited passage ids retrieved in the run.

    Retrieval is the value results of `tool`, or of any tool whose result has the citation shape
    `{ abstain, passages }`. An answer that cites nothing is not scored.
    """
    return _scorer("citationsInContext", lambda input: score_citations(input, cited, tool))


def no_forbidden_source(
    *, forbidden: Forbidden, cited: CitedAccessor | None = None, tool: str | None = None
) -> Scorer[EvalCase]:
    """Score 1 when no retrieved or cited passage is forbidden.

    `forbidden` lists passage ids, checked against retrieved and cited ids, or is a predicate on
    a retrieved passage; a predicate with `cited` raises `LugosConfigError`, since a cited id
    alone is not a passage.
    """
    # A cited id alone is not a Passage, so a predicate could never judge it (lugos-qo5).
    if callable(forbidden) and cited is not None:
        raise LugosConfigError(
            "noForbiddenSource: cited is checked against a list of forbidden ids, not a"
            " predicate; list the ids to forbid citations too"
        )
    return _scorer(
        "noForbiddenSource", lambda input: score_forbidden(input, forbidden, cited, tool)
    )
