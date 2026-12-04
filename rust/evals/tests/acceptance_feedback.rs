// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/acceptance/feedback.test.ts
//!
//! FR-EVL11: feedback records (ADR 0014, section 6), through the crate's public API.

use lugos_core::Usage;
use lugos_evals::{
    Feedback, FeedbackLink, NotScoredCode, ScoreResult, feedback_from, format_feedback,
};
use lugos_testing::fixed_clock;
use serde_json::{Value, json};
use std::collections::BTreeMap;

const AT: u64 = 1_700_000_000_000;

fn scores(entries: Vec<(&str, ScoreResult)>) -> BTreeMap<String, ScoreResult> {
    entries.into_iter().map(|(name, result)| (name.to_owned(), result)).collect()
}

/// FR-EVL11: given scores scored, not scored with a code, not scored without one and labelled, a
/// run id, a fixed clock and a link, when feedbackFrom then formatFeedback run, then there is one
/// JSON-safe record per scorer, at from the clock, the link ids filled, and a not-scored result
/// gives error and reason, never value 0
#[test]
fn feedback_gives_one_record_per_scorer() {
    let mut judge = ScoreResult::scored(1.0);
    judge.label = Some("correct".to_owned());
    judge.explanation = Some("Same delay.".to_owned());
    judge.usage = Some(
        serde_json::from_value::<Usage>(json!({ "inputTokens": 80, "outputTokens": 12 }))
            .expect("usage"),
    );
    let scores = scores(vec![
        ("judge", judge),
        (
            "trajectoryMatch",
            ScoreResult::not_scored("case q has no expected trajectory")
                .with_code(NotScoredCode::NotApplicable),
        ),
        ("abstained", ScoreResult::not_scored("unlabelled")),
        ("exactMatch", ScoreResult::scored(0.0)),
    ]);
    let mut link = FeedbackLink::default();
    link.trace_id = Some("4bf92f3577b34da6a3ce929d0e0e4736".to_owned());
    link.span_id = Some("00f067aa0ba902b7".to_owned());
    link.response_id = Some("resp-1".to_owned());

    let records = feedback_from("run-7", &scores, &fixed_clock(AT, 0), Some(&link));

    let linked = |record: Value| {
        let mut record = record;
        record["traceId"] = json!("4bf92f3577b34da6a3ce929d0e0e4736");
        record["spanId"] = json!("00f067aa0ba902b7");
        record["responseId"] = json!("resp-1");
        serde_json::from_value::<Feedback>(record).expect("a record")
    };
    let expected = vec![
        linked(json!({ "runId": "run-7", "name": "abstained", "at": AT,
            "error": "not_applicable", "reason": "unlabelled" })),
        linked(json!({ "runId": "run-7", "name": "exactMatch", "at": AT, "value": 0 })),
        linked(json!({ "runId": "run-7", "name": "judge", "at": AT, "value": 1,
            "label": "correct", "explanation": "Same delay." })),
        linked(json!({ "runId": "run-7", "name": "trajectoryMatch", "at": AT,
            "error": "not_applicable", "reason": "case q has no expected trajectory" })),
    ];
    assert_eq!(records, expected);
    let jsonl = format_feedback(&records);
    assert_eq!(jsonl.split('\n').count(), 5);
    assert!(jsonl.ends_with('\n'));
    let read: Vec<Feedback> =
        jsonl.lines().map(|line| serde_json::from_str(line).expect("a record")).collect();
    assert_eq!(read, records);
    assert_eq!(
        feedback_from(
            "run-8",
            &self::scores(vec![("exactMatch", ScoreResult::scored(1.0))]),
            &fixed_clock(5, 0),
            None
        ),
        vec![Feedback {
            run_id: "run-8".to_owned(),
            name: "exactMatch".to_owned(),
            at: 5,
            value: Some(1.0),
            ..Feedback::default()
        }]
    );
    // A link carries only its three ids, so it cannot overwrite the record (judge finding 5): the
    // reference's loose link `{ responseId, runId, value }` has no Rust spelling.
    let mut loose = FeedbackLink::default();
    loose.response_id = Some("resp-9".to_owned());
    assert_eq!(
        feedback_from(
            "run-9",
            &self::scores(vec![("exactMatch", ScoreResult::scored(1.0))]),
            &fixed_clock(5, 0),
            Some(&loose)
        ),
        vec![Feedback {
            run_id: "run-9".to_owned(),
            name: "exactMatch".to_owned(),
            at: 5,
            value: Some(1.0),
            response_id: Some("resp-9".to_owned()),
            ..Feedback::default()
        }]
    );
}
