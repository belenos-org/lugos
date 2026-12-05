# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/evaluation-event.test.ts
"""FR-EVL12 (ADR 0014, section 6): the evaluation event built from feedback records.

Checked against the vendored fixture of `semantic-conventions-genai` v0.1.0.
"""

import json
from dataclasses import dataclass, replace

from lugos.otel import evaluation_event
from lugos.testing import OfflineTestCase

from ..support.conventions import EVALUATION_EVENT as FIXTURE


@dataclass(frozen=True, kw_only=True)
class Record:
    """A feedback record, as `feedback_from` of lugos.evals returns it."""

    run_id: str
    name: str
    at: int
    value: float | None = None
    label: str | None = None
    explanation: str | None = None
    error: str | None = None
    reason: str | None = None
    response_id: str | None = None


SCORED = Record(
    run_id="run-7",
    name="judge",
    at=1_700_000_000_000,
    value=1,
    label="correct",
    explanation="The answer repeats the customer address.",
    response_id="resp-1",
)
FAILED = Record(
    run_id="run-7",
    name="trajectoryMatch",
    at=1_700_000_000_000,
    error="judge_failed",
    reason="the judge failed: model_failed for user jane@example.com",
)


class EvaluationEventTest(OfflineTestCase):
    """FR-EVL12."""

    def test_event(self) -> None:
        """FR-EVL12: given feedback records with an explanation, an error and a response id, when
        evaluationEvent runs with default options then with content event, then the event and
        attribute names come from the v0.1.0 fixture, no attribute holds the explanation or
        reason by default, error.type is one of the four codes or _OTHER, and gen_ai.agent.id is
        never set
        """
        event = evaluation_event(SCORED)
        error = evaluation_event(FAILED)
        with_content = evaluation_event(SCORED, content="event")
        unknown = evaluation_event(replace(FAILED, error="boom"))

        self.assertEqual(event.name, FIXTURE["name"])
        self.assertEqual(
            event.attributes,
            {
                FIXTURE["evaluation_name"]: "judge",
                FIXTURE["score_value"]: 1,
                FIXTURE["score_label"]: "correct",
                FIXTURE["response_id"]: "resp-1",
            },
        )
        self.assertEqual(
            error.attributes,
            {FIXTURE["evaluation_name"]: "trajectoryMatch", FIXTURE["error_type"]: "judge_failed"},
        )
        self.assertEqual(with_content.attributes[FIXTURE["explanation"]], SCORED.explanation)
        self.assertEqual(evaluation_event(FAILED, content="event").attributes, error.attributes)
        self.assertEqual(unknown.attributes[FIXTURE["error_type"]], FIXTURE["other_error"])
        for code in ("not_applicable", "output_invalid", "judge_failed", "scorer_failed"):
            coded = evaluation_event(replace(FAILED, error=code))
            self.assertEqual(coded.attributes[FIXTURE["error_type"]], code)
        for each in (event, error, unknown):
            values = json.dumps(list(each.attributes.values()))
            self.assertNotIn("address", values)
            self.assertNotIn("jane@example.com", values)
        for each in (event, error, with_content, unknown):
            self.assertNotIn("gen_ai.agent.id", each.attributes)
            self.assertNotIn("run-7", json.dumps([each.name, dict(each.attributes)]))
