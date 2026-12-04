# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/acceptance/feedback.test.ts
"""FR-EVL11: feedback records (ADR 0014, section 6), through the package's entry point."""

import json

from lugos.core import Usage
from lugos.evals import (
    Feedback,
    FeedbackLink,
    NotScored,
    Scored,
    ScoreResult,
    feedback_from,
    format_feedback,
)
from lugos.testing import OfflineTestCase, fixed_clock


class FeedbackTest(OfflineTestCase):
    """FR-EVL11."""

    def test_feedback(self) -> None:
        """FR-EVL11: given scores scored, not scored with a code, not scored without one and
        labelled, a run id, a fixed clock and a link, when feedbackFrom then formatFeedback run,
        then there is one JSON-safe record per scorer, at from the clock, the link ids filled, and
        a not-scored result gives error and reason, never value 0
        """
        scores: dict[str, ScoreResult] = {
            "judge": Scored(
                score=1,
                label="correct",
                explanation="Same delay.",
                usage=Usage(input_tokens=80, output_tokens=12),
            ),
            "trajectoryMatch": NotScored(
                not_scored="case q has no expected trajectory", code="not_applicable"
            ),
            "abstained": NotScored(not_scored="unlabelled"),
            "exactMatch": Scored(score=0),
        }
        trace, span = "4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"

        records = feedback_from(
            run_id="run-7",
            scores=scores,
            clock=fixed_clock(1_700_000_000_000),
            link=FeedbackLink(trace_id=trace, span_id=span, response_id="resp-1"),
        )

        at = 1_700_000_000_000
        self.assertEqual(
            records,
            [
                Feedback(
                    run_id="run-7",
                    name="abstained",
                    at=at,
                    error="not_applicable",
                    reason="unlabelled",
                    trace_id=trace,
                    span_id=span,
                    response_id="resp-1",
                ),
                Feedback(
                    run_id="run-7",
                    name="exactMatch",
                    at=at,
                    value=0,
                    trace_id=trace,
                    span_id=span,
                    response_id="resp-1",
                ),
                Feedback(
                    run_id="run-7",
                    name="judge",
                    at=at,
                    value=1,
                    label="correct",
                    explanation="Same delay.",
                    trace_id=trace,
                    span_id=span,
                    response_id="resp-1",
                ),
                Feedback(
                    run_id="run-7",
                    name="trajectoryMatch",
                    at=at,
                    error="not_applicable",
                    reason="case q has no expected trajectory",
                    trace_id=trace,
                    span_id=span,
                    response_id="resp-1",
                ),
            ],
        )
        jsonl = format_feedback(records)
        self.assertEqual(len(jsonl.split("\n")), 5)
        self.assertTrue(jsonl.endswith("\n"))
        link = {
            "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
            "spanId": "00f067aa0ba902b7",
            "responseId": "resp-1",
        }
        self.assertEqual(
            [json.loads(line) for line in jsonl.split("\n")[:4]],
            [
                {"runId": "run-7", "name": "abstained", "at": at, "error": "not_applicable"}
                | {"reason": "unlabelled"}
                | link,
                {"runId": "run-7", "name": "exactMatch", "at": at, "value": 0} | link,
                {"runId": "run-7", "name": "judge", "at": at, "value": 1, "label": "correct"}
                | {"explanation": "Same delay."}
                | link,
                {"runId": "run-7", "name": "trajectoryMatch", "at": at, "error": "not_applicable"}
                | {"reason": "case q has no expected trajectory"}
                | link,
            ],
        )
        self.assertEqual(
            feedback_from(
                run_id="run-8", scores={"exactMatch": Scored(score=1)}, clock=fixed_clock(5)
            ),
            [Feedback(run_id="run-8", name="exactMatch", at=5, value=1)],
        )
        # A link carries only its three ids, so it cannot overwrite the record (judge finding 5).
        self.assertEqual(
            feedback_from(
                run_id="run-9",
                scores={"exactMatch": Scored(score=1)},
                clock=fixed_clock(5),
                link=FeedbackLink(response_id="resp-9"),
            ),
            [Feedback(run_id="run-9", name="exactMatch", at=5, value=1, response_id="resp-9")],
        )
