// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/record-evaluation-results.test.ts
//!
//! Task: turn the score of a run into the OpenTelemetry evaluation event, so that the tools that
//! read GenAI telemetry show it next to the run.

use lugos_otel::{
    Evaluation, EvaluationContent, EvaluationEvent, EvaluationEventOptions, evaluation_event,
};
use serde_json::json;

/// given a feedback record, when evaluationEvent builds the event, then it carries the name,
/// score, label and response id, and the judge explanation only when content is asked for
#[test]
fn the_event_carries_the_score_and_the_explanation_only_on_request() {
    // A feedback record, as `feedback_from` of lugos-evals gives it; any record of this shape works.
    let mut record = Evaluation::new("correctness");
    record.value = Some(1.0);
    record.label = Some("correct".to_owned());
    record.explanation =
        Some("The answer gives the customer the 14-day delay of the policy.".to_owned());
    record.response_id = Some("resp-42".to_owned());

    let event: EvaluationEvent = evaluation_event(&record, EvaluationEventOptions::default());

    assert_eq!(event.name, "gen_ai.evaluation.result");
    assert_eq!(
        serde_json::to_value(&event.attributes).expect("JSON"),
        json!({
            "gen_ai.evaluation.name": "correctness",
            "gen_ai.evaluation.score.value": 1.0,
            "gen_ai.evaluation.score.label": "correct",
            "gen_ai.response.id": "resp-42",
        })
    );
    // The explanation can quote user content, so it is recorded only on request.
    let mut options = EvaluationEventOptions::default();
    options.content = EvaluationContent::Event;
    let with_content = evaluation_event(&record, options);
    assert_eq!(with_content.attributes["gen_ai.evaluation.explanation"], json!(record.explanation));
    // The application emits it through its own Logs API, under the scored span's context.
}

/// given a run that was not scored, when evaluationEvent builds the event, then error.type holds
/// the not-scored code and the free-text reason is never recorded
#[test]
fn a_run_not_scored_gives_its_code_and_never_its_reason() {
    // A whole feedback record can be read: the fields the event does not read are ignored.
    let not_scored: Evaluation = serde_json::from_value(json!({
        "runId": "run-8",
        "name": "correctness",
        "error": "judge_failed",
        "reason": "the judge failed: model_failed",
    }))
    .expect("a feedback record");

    let failed = evaluation_event(&not_scored, EvaluationEventOptions::default());

    assert_eq!(
        serde_json::to_value(&failed.attributes).expect("JSON"),
        json!({ "gen_ai.evaluation.name": "correctness", "error.type": "judge_failed" })
    );
}
