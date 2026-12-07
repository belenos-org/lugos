// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/evaluation-event.test.ts
//!
//! FR-EVL12 (ADR 0014, section 6): the OpenTelemetry evaluation event built from feedback records,
//! checked against the vendored fixture of `semantic-conventions-genai` v0.1.0: the event
//! `gen_ai.evaluation.result` (`model/gen-ai/events.yaml:75`) and its attributes `error.type`
//! (:83), `gen_ai.evaluation.name` (:84), `gen_ai.evaluation.score.value` (:86),
//! `gen_ai.evaluation.score.label` (:89), `gen_ai.evaluation.explanation` (:92) and
//! `gen_ai.response.id` (:94); `_OTHER` is the registry's fallback of `error.type`.

use lugos_otel::{Evaluation, EvaluationContent, EvaluationEventOptions, evaluation_event};
use serde_json::{Value, json};

const EVENT: &str = "gen_ai.evaluation.result";
const ERROR_TYPE: &str = "error.type";
const OTHER: &str = "_OTHER";

fn record(value: Value) -> Evaluation {
    serde_json::from_value(value).expect("a feedback record")
}

fn content(content: EvaluationContent) -> EvaluationEventOptions {
    let mut options = EvaluationEventOptions::default();
    options.content = content;
    options
}

/// FR-EVL12: given feedback records with an explanation, an error and a response id, when
/// evaluationEvent runs with default options then with content event, then the event and attribute
/// names come from the v0.1.0 fixture, no attribute holds the explanation or reason by default,
/// error.type is one of the four codes or _OTHER, and gen_ai.agent.id is never set
#[test]
fn the_evaluation_event_follows_the_conventions_and_records_no_content_by_default() {
    let scored = json!({
        "runId": "run-7", "name": "judge", "at": 1_700_000_000_000_u64, "value": 1, "label": "correct",
        "explanation": "The answer repeats the customer address.", "responseId": "resp-1",
    });
    let failed = json!({
        "runId": "run-7", "name": "trajectoryMatch", "at": 1_700_000_000_000_u64, "error": "judge_failed",
        "reason": "the judge failed: model_failed for user jane@example.com",
    });
    let mut boom = failed.clone();
    boom["error"] = json!("boom");
    let event = evaluation_event(&record(scored.clone()), content(EvaluationContent::None));
    let error = evaluation_event(&record(failed.clone()), content(EvaluationContent::None));
    let with_content = evaluation_event(&record(scored.clone()), content(EvaluationContent::Event));
    let unknown = evaluation_event(&record(boom), content(EvaluationContent::None));

    let as_json = |event: &lugos_otel::EvaluationEvent| serde_json::to_value(event).expect("JSON");
    assert_eq!(
        as_json(&event),
        json!({ "name": EVENT, "attributes": {
            "gen_ai.evaluation.name": "judge",
            "gen_ai.evaluation.score.value": 1.0,
            "gen_ai.evaluation.score.label": "correct",
            "gen_ai.response.id": "resp-1",
        } })
    );
    assert_eq!(
        as_json(&error),
        json!({ "name": EVENT, "attributes": { "gen_ai.evaluation.name": "trajectoryMatch", ERROR_TYPE: "judge_failed" } })
    );
    assert_eq!(with_content.attributes["gen_ai.evaluation.explanation"], scored["explanation"]);
    let failed_with_content =
        evaluation_event(&record(failed.clone()), content(EvaluationContent::Event));
    assert_eq!(failed_with_content.attributes, error.attributes);
    assert_eq!(unknown.attributes[ERROR_TYPE], OTHER);
    for code in ["not_applicable", "output_invalid", "judge_failed", "scorer_failed"] {
        let mut each = failed.clone();
        each["error"] = json!(code);
        let event = evaluation_event(&record(each), content(EvaluationContent::None));
        assert_eq!(event.attributes[ERROR_TYPE], code);
    }
    for each in [&event, &error, &unknown] {
        let values: Vec<&Value> = each.attributes.values().collect();
        let values = serde_json::to_string(&values).expect("JSON");
        assert!(!values.contains("address"));
        assert!(!values.contains("jane@example.com"));
    }
    for each in [&event, &error, &with_content, &unknown] {
        assert!(!each.attributes.contains_key("gen_ai.agent.id"));
        assert!(!as_json(each).to_string().contains("run-7"));
    }
}
