# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Scorer results and inputs (ADR 0004, section 5).

A run is not scored rather than scored 0 when the scorer cannot judge it.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Generic, Literal, TypeAlias, TypeVar

from lugos.core import UNSET, Absent, AgentEvent, JsonValue, LugosConfigError, RunResult, Usage

NotScoredCode: TypeAlias = Literal[
    "not_applicable", "output_invalid", "judge_failed", "scorer_failed"
]
"""Why a run was not scored; a scorer that sets no code means `not_applicable` (ADR 0014, §2)."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Scored:
    """A score in [0, 1]. A judge adds its reasoning (`explanation`), `label` and `usage`."""

    score: float
    explanation: str | None = None
    label: str | None = None
    usage: Usage | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class NotScored:
    """Why the run was not scored, which is never 0, and the code of that reason."""

    not_scored: str
    code: NotScoredCode | None = None
    explanation: str | None = None
    label: str | None = None
    usage: Usage | None = None


ScoreResult: TypeAlias = Scored | NotScored
"""A score in [0, 1], or the reason why the run was not scored."""


@dataclass(frozen=True, slots=True, kw_only=True)
class TrajectoryEntry:
    """One tool call the model asked for: its arguments as JSON `input`, or their text as `raw`."""

    name: str
    input: JsonValue | Absent = UNSET
    raw: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Expected:
    """What a case expects: the run's output and the tool calls the model asks for."""

    output: JsonValue | Absent = UNSET
    trajectory: tuple[TrajectoryEntry, ...] | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class EvalCase:
    """One case of a golden set: its id, the expected abstention if known, what it expects.

    An application adds its own fields in a subclass (a frozen, keyword-only dataclass).
    """

    id: str
    should_abstain: bool | None = None
    expected: Expected | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ScoredRun:
    """A run to score: its events and the `RunResult` folded from them."""

    events: Sequence[AgentEvent]
    result: RunResult


Case_co = TypeVar("Case_co", bound=EvalCase, covariant=True)
"""The case type a scorer input holds."""


@dataclass(frozen=True, slots=True, kw_only=True)
class ScorerInput(ScoredRun, Generic[Case_co]):
    """What a scorer receives: the case and the run of that case."""

    case: Case_co


def check_score(name: str, result: object) -> ScoreResult:
    """Return `result`, or raise `LugosConfigError` naming the scorer when it is not a result.

    The type forbids anything else, but a scorer the type checker did not see must still fail.
    """
    if not isinstance(result, Scored | NotScored):
        raise LugosConfigError(f"scorer {name} returned {result!r}, not Scored or NotScored")
    if isinstance(result, Scored) and not 0 <= result.score <= 1:
        raise LugosConfigError(f"scorer {name} returned {result.score}, outside [0, 1]")
    return result


def check_name(name: str) -> str:
    """Return `name`, or raise `LugosConfigError` when it is empty."""
    if name == "":
        raise LugosConfigError("a scorer needs a non-empty name")
    return name
