# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/keep-scores-as-feedback-records.test.ts
"""Keep scores as feedback records.

Task: keep the scores of production runs as feedback records, linked to the run's trace, in a
JSONL file the application writes.
"""

from datetime import UTC, datetime

from lugos.evals import Feedback, FeedbackLink, NotScored, Scored, feedback_from, format_feedback
from lugos.testing import OfflineTestCase, fixed_clock

AT = int(datetime(2026, 12, 3, tzinfo=UTC).timestamp() * 1000)


class KeepScoresAsFeedbackRecordsTest(OfflineTestCase):
    """Keep scores as feedback records."""

    def test_records(self) -> None:
        """given the scores of a run and the ids of its trace, when feedbackFrom and
        formatFeedback run, then each scorer gives one record with the time and the link, and a
        not-scored result keeps its code and reason
        """
        # The trace and span ids are the application's: lugos holds none.
        link = FeedbackLink(trace_id="4bf92f3577b34da6a3ce929d0e0e4736", span_id="00f067aa0ba902b7")

        records: list[Feedback] = feedback_from(
            run_id="run-7",
            scores={
                "exactMatch": Scored(score=1),
                "judge": NotScored(
                    not_scored="the judge failed: model_failed", code="judge_failed"
                ),
            },
            clock=fixed_clock(AT),
            link=link,
        )

        trace, span = link.trace_id, link.span_id
        self.assertEqual(
            records,
            [
                Feedback(
                    run_id="run-7", name="exactMatch", at=AT, value=1, trace_id=trace, span_id=span
                ),
                Feedback(
                    run_id="run-7",
                    name="judge",
                    at=AT,
                    error="judge_failed",
                    reason="the judge failed: model_failed",
                    trace_id=trace,
                    span_id=span,
                ),
            ],
        )
        # One JSON object per line: append it to the application's feedback file.
        self.assertEqual(
            format_feedback(records),
            '{"runId":"run-7","name":"exactMatch","at":1796256000000,"value":1,'
            '"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b7"}\n'
            '{"runId":"run-7","name":"judge","at":1796256000000,"error":"judge_failed",'
            '"reason":"the judge failed: model_failed",'
            '"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b7"}\n',
        )
