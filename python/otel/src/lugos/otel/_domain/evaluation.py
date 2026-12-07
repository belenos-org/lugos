# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The evaluation event of semantic-conventions-genai v0.1.0 (ADR 0014, section 6).

It is built from a feedback record, read through a structural type, so this package does not
import evals. Content (the judge's explanation) is recorded only on request, and the free-text
reason never.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, Protocol

from .spans import Redact

CODES = ("not_applicable", "output_invalid", "judge_failed", "scorer_failed")


class Evaluation(Protocol):
    """The fields of a feedback record that the evaluation event reads; None when absent."""

    @property
    def name(self) -> str:
        """The scorer's name."""
        ...

    @property
    def value(self) -> float | None:
        """The score."""
        ...

    @property
    def label(self) -> str | None:
        """The score's label."""
        ...

    @property
    def explanation(self) -> str | None:
        """The judge's explanation: content, recorded only on request."""
        ...

    @property
    def error(self) -> str | None:
        """The not-scored code."""
        ...

    @property
    def response_id(self) -> str | None:
        """The scored model response's id."""
        ...


@dataclass(frozen=True, slots=True, kw_only=True)
class EvaluationEvent:
    """A log-based event: the caller emits it through its own Logs API."""

    name: Literal["gen_ai.evaluation.result"]
    attributes: Mapping[str, str | int | float]


def evaluation_event(
    record: Evaluation,
    *,
    content: Literal["none", "event"] = "none",
    redact: Redact | None = None,
) -> EvaluationEvent:
    """Return the `gen_ai.evaluation.result` event of `record`.

    `error.type` is one of the four not-scored codes, any other value `_OTHER`. With
    `content="event"` the explanation is recorded too, as `redact(explanation, "assistant")` when
    `redact` is given (ADR 0020, section 6).
    """
    attributes: dict[str, str | int | float] = {"gen_ai.evaluation.name": record.name}
    if record.value is not None:
        attributes["gen_ai.evaluation.score.value"] = record.value
    if record.label is not None:
        attributes["gen_ai.evaluation.score.label"] = record.label
    if content == "event" and (explanation := record.explanation) is not None:
        attributes["gen_ai.evaluation.explanation"] = (
            explanation if redact is None else redact(explanation, "assistant")
        )
    if record.response_id is not None:
        attributes["gen_ai.response.id"] = record.response_id
    if record.error is not None:
        attributes["error.type"] = record.error if record.error in CODES else "_OTHER"
    return EvaluationEvent(name="gen_ai.evaluation.result", attributes=attributes)
