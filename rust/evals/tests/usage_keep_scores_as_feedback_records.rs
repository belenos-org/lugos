// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/keep-scores-as-feedback-records.test.ts
//!
//! Task: keep the scores of production runs as feedback records, linked to the run's trace, in a
//! JSONL file the application writes.

use lugos_evals::{
    Feedback, FeedbackLink, NotScoredCode, ScoreResult, feedback_from, format_feedback,
};
use lugos_testing::fixed_clock;
use std::collections::BTreeMap;

/// given the scores of a run and the ids of its trace, when feedbackFrom and formatFeedback run,
/// then each scorer gives one record with the time and the link, and a not-scored result keeps its
/// code and reason
#[test]
fn scores_become_linked_feedback_records() {
    // The trace and span ids are the application's: lugos holds none.
    let mut link = FeedbackLink::default();
    link.trace_id = Some("4bf92f3577b34da6a3ce929d0e0e4736".to_owned());
    link.span_id = Some("00f067aa0ba902b7".to_owned());
    let scores = BTreeMap::from([
        ("exactMatch".to_owned(), ScoreResult::scored(1.0)),
        (
            "judge".to_owned(),
            ScoreResult::not_scored("the judge failed: model_failed")
                .with_code(NotScoredCode::JudgeFailed),
        ),
    ]);
    // 2026-12-03 at midnight UTC, in milliseconds.
    let at: u64 = 1_796_256_000_000;

    let records: Vec<Feedback> = feedback_from("run-7", &scores, &fixed_clock(at, 0), Some(&link));

    // One JSON object per line: append it to the application's feedback file.
    let lines = [
        r#"{"runId":"run-7","name":"exactMatch","at":1796256000000,"value":1,"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b7"}"#,
        r#"{"runId":"run-7","name":"judge","at":1796256000000,"error":"judge_failed","reason":"the judge failed: model_failed","traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":"00f067aa0ba902b7"}"#,
    ];
    assert_eq!(format_feedback(&records), format!("{}\n", lines.join("\n")));
}
