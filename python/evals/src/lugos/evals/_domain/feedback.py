# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Feedback records (ADR 0014, section 6).

One JSON-safe record per scorer of a run, for a store or an OpenTelemetry evaluation event.
lugos holds no trace, span or response id: the caller links them.
"""

import dataclasses
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from lugos.core import Clock, JsonValue

from .json import json_text
from .report import by_name
from .score import NotScoredCode, Scored, ScoreResult


@dataclass(frozen=True, slots=True, kw_only=True)
class FeedbackLink:
    """The caller's ids that tie a record to the scored run's trace, span or model response."""

    trace_id: str | None = None
    span_id: str | None = None
    response_id: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Feedback:
    """One scorer's result for one run: `value` when scored, else `error` and `reason`.

    `at` comes from the caller's clock.
    """

    run_id: str
    name: str
    at: int
    value: float | None = None
    error: NotScoredCode | None = None
    reason: str | None = None
    label: str | None = None
    explanation: str | None = None
    trace_id: str | None = None
    span_id: str | None = None
    response_id: str | None = None


def feedback_from(
    *,
    run_id: str,
    scores: Mapping[str, ScoreResult],
    clock: Clock,
    link: FeedbackLink | None = None,
) -> list[Feedback]:
    """Return one record per scorer, sorted by name.

    A not-scored result without a code reads as `not_applicable`.
    """
    at = clock.now()
    ids = link or FeedbackLink()
    return [
        Feedback(
            run_id=run_id,
            name=name,
            at=at,
            value=result.score if isinstance(result, Scored) else None,
            error=None if isinstance(result, Scored) else result.code or "not_applicable",
            reason=None if isinstance(result, Scored) else result.not_scored,
            label=result.label,
            explanation=result.explanation,
            trace_id=ids.trace_id,
            span_id=ids.span_id,
            response_id=ids.response_id,
        )
        for name, result in by_name(scores)
    ]


def feedback_to_json(record: Feedback) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a record; absent members are left out."""
    out: dict[str, JsonValue] = {"runId": record.run_id, "name": record.name, "at": record.at}
    for field in dataclasses.fields(record)[3:]:
        value: JsonValue = getattr(record, field.name)
        if value is not None:
            head, *rest = field.name.split("_")
            out[head + "".join(word.capitalize() for word in rest)] = value
    return out


def format_feedback(records: Sequence[Feedback]) -> str:
    """Write records as JSONL, one per line; the caller writes the file."""
    return "".join(json_text(feedback_to_json(record)) + "\n" for record in records)
