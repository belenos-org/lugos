# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The deterministic score functions of the built-in scorers (ADR 0004, section 5)."""

from collections.abc import Callable, Sequence
from typing import TypeAlias

from lugos.core import RunResult

from .passages import Passage, retrieved_passages
from .score import EvalCase, NotScored, Scored, ScoredRun, ScoreResult, ScorerInput

CitedAccessor: TypeAlias = Callable[[RunResult], Sequence[str]]
"""Reads the passage ids an answer cites; the answer's format is the application's."""

Forbidden: TypeAlias = Sequence[str] | Callable[[Passage], bool]
"""Forbidden passage ids, or a predicate on a retrieved passage."""


def _binary(passed: bool) -> ScoreResult:
    return Scored(score=1 if passed else 0)


def score_abstention(
    input: ScorerInput[EvalCase], abstained: Callable[[ScoredRun], bool]
) -> ScoreResult:
    """Score 1 when the observed abstention matches `should_abstain`; unlabelled: not scored."""
    expected = input.case.should_abstain
    if expected is None:
        return NotScored(not_scored=f"case {input.case.id} has no shouldAbstain label")
    return _binary(abstained(ScoredRun(events=input.events, result=input.result)) == expected)


def score_citations(
    input: ScorerInput[EvalCase], cited: CitedAccessor, tool: str | None
) -> ScoreResult:
    """Score the share of distinct cited ids that were retrieved in the run."""
    ids = dict.fromkeys(cited(input.result))
    if not ids:
        return NotScored(not_scored="the answer cites no passage")
    retrieved = retrieved_passages(input.events, tool)
    if isinstance(retrieved, str):
        return NotScored(not_scored=retrieved)
    known = {passage.id for passage in retrieved}
    return Scored(score=len([id for id in ids if id in known]) / len(ids))


def score_forbidden(
    input: ScorerInput[EvalCase],
    forbidden: Forbidden,
    cited: CitedAccessor | None,
    tool: str | None,
) -> ScoreResult:
    """Score 1 when no retrieved passage, and no cited id, is forbidden."""
    retrieved = retrieved_passages(input.events, tool)
    if isinstance(retrieved, str):
        return NotScored(not_scored=retrieved)
    if callable(forbidden):
        return _binary(not any(forbidden(passage) for passage in retrieved))
    ids = set(forbidden)
    cited_ids: Sequence[str] = () if cited is None else cited(input.result)
    return _binary(
        not any(passage.id in ids for passage in retrieved)
        and not any(id in ids for id in cited_ids)
    )
