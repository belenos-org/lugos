# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/record-evaluation-results.test.ts
"""Task: turn the score of a run into the OpenTelemetry evaluation event.

The tools that read GenAI telemetry then show it next to the run.
"""

from dataclasses import dataclass

from lugos.otel import Evaluation, EvaluationEvent, evaluation_event
from lugos.testing import OfflineTestCase


@dataclass(frozen=True, kw_only=True)
class Feedback:
    """A feedback record, as `feedback_from` of lugos.evals returns it; any such object works."""

    run_id: str
    name: str
    value: float | None = None
    label: str | None = None
    explanation: str | None = None
    error: str | None = None
    reason: str | None = None
    response_id: str | None = None


class RecordEvaluationResultsTest(OfflineTestCase):
    """Record evaluation results."""

    def test_scored(self) -> None:
        """given a feedback record, when evaluationEvent builds the event, then it carries the
        name, score, label and response id, and the judge explanation only when content is asked
        for
        """
        record: Evaluation = Feedback(
            run_id="run-7",
            name="correctness",
            value=1,
            label="correct",
            explanation="The answer gives the customer the 14-day delay of the policy.",
            response_id="resp-42",
        )
        event: EvaluationEvent = evaluation_event(record)

        self.assertEqual(
            event,
            EvaluationEvent(
                name="gen_ai.evaluation.result",
                attributes={
                    "gen_ai.evaluation.name": "correctness",
                    "gen_ai.evaluation.score.value": 1,
                    "gen_ai.evaluation.score.label": "correct",
                    "gen_ai.response.id": "resp-42",
                },
            ),
        )
        # The explanation can quote user content, so it is recorded only on request.
        with_content = evaluation_event(record, content="event")
        self.assertEqual(
            with_content.attributes["gen_ai.evaluation.explanation"], record.explanation
        )
        # The application emits it through its own Logs API, under the scored span's context.

    def test_not_scored(self) -> None:
        """given a run that was not scored, when evaluationEvent builds the event, then
        error.type holds the not-scored code and the free-text reason is never recorded
        """
        # A whole feedback record can be passed: the fields the event does not read are ignored.
        not_scored = Feedback(
            run_id="run-8",
            name="correctness",
            error="judge_failed",
            reason="the judge failed: model_failed",
        )
        failed = evaluation_event(not_scored)

        self.assertEqual(
            failed.attributes,
            {"gen_ai.evaluation.name": "correctness", "error.type": "judge_failed"},
        )
