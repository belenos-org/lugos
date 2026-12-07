// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/evaluation-redact.test.ts
//!
//! FR-FU10 (ADR 0020, section 6): the trace's redact applied to a judge's explanation recorded on
//! the evaluation event, at the place `Assistant`, since the explanation is model output.

use std::sync::{Arc, Mutex};

use lugos_otel::{
    Evaluation, EvaluationContent, EvaluationEventOptions, Redact, RedactWhere, evaluation_event,
};
use serde_json::json;

fn options(content: EvaluationContent, redact: Option<Redact>) -> EvaluationEventOptions {
    let mut options = EvaluationEventOptions::default();
    options.content = content;
    options.redact = redact;
    options
}

/// FR-FU10: given an evaluation record with an explanation and a redact function, when
/// evaluationEvent builds the event with content event, none or absent, then without redact, then
/// with event the explanation is redact(explanation, assistant) and redact ran once with
/// assistant, with none or absent redact never runs and no explanation is set, and without redact
/// the event is identical to today
#[test]
fn redact_applies_to_the_explanation_at_the_assistant_place() {
    let mut scored = Evaluation::new("judge");
    scored.value = Some(1.0);
    scored.label = Some("correct".to_owned());
    let explanation = "The answer repeats the customer address jane@example.com.";
    scored.explanation = Some(explanation.to_owned());
    scored.response_id = Some("resp-1".to_owned());
    let calls: Arc<Mutex<Vec<(String, RedactWhere)>>> = Arc::default();
    let seen = Arc::clone(&calls);
    let redact: Redact = Arc::new(move |text: &str, where_: RedactWhere| {
        seen.lock().expect("calls").push((text.to_owned(), where_));
        text.replace("jane@example.com", "[email]")
    });

    let with_content =
        evaluation_event(&scored, options(EvaluationContent::Event, Some(Arc::clone(&redact))));
    assert_eq!(with_content.name, "gen_ai.evaluation.result");
    assert_eq!(
        serde_json::to_value(&with_content.attributes).expect("JSON"),
        json!({
            "gen_ai.evaluation.name": "judge",
            "gen_ai.evaluation.score.value": 1.0,
            "gen_ai.evaluation.score.label": "correct",
            "gen_ai.evaluation.explanation": "The answer repeats the customer address [email].",
            "gen_ai.response.id": "resp-1",
        })
    );
    assert_eq!(
        *calls.lock().expect("calls"),
        vec![(explanation.to_owned(), RedactWhere::Assistant)]
    );

    calls.lock().expect("calls").clear();
    let none =
        evaluation_event(&scored, options(EvaluationContent::None, Some(Arc::clone(&redact))));
    let mut absent = EvaluationEventOptions::default();
    absent.redact = Some(redact);
    let absent = evaluation_event(&scored, absent);
    assert!(calls.lock().expect("calls").is_empty());
    assert!(!none.attributes.contains_key("gen_ai.evaluation.explanation"));
    assert_eq!(absent, none);

    let plain = evaluation_event(&scored, options(EvaluationContent::Event, None));
    let mut expected = with_content.attributes.clone();
    expected.insert("gen_ai.evaluation.explanation".to_owned(), json!(explanation));
    assert_eq!(plain.attributes, expected);
    assert_eq!(evaluation_event(&scored, EvaluationEventOptions::default()), none);
    assert_eq!(evaluation_event(&scored, options(EvaluationContent::None, None)), none);
}

/// FR-FU10: given a redact function that returns no text, as an untyped caller may write, when
/// evaluationEvent builds the event with content event, then the explanation is not recorded as it
/// was given
///
/// A Rust `Redact` returns a `String`, so no text is the empty string.
#[test]
fn redact_that_returns_no_text_never_records_the_explanation() {
    let mut scored = Evaluation::new("judge");
    scored.explanation =
        Some("The answer repeats the customer address jane@example.com.".to_owned());
    let forgetful: Redact = Arc::new(|_: &str, _: RedactWhere| String::new());
    let event = evaluation_event(&scored, options(EvaluationContent::Event, Some(forgetful)));
    let text = serde_json::to_string(&event.attributes).expect("JSON");
    assert!(!text.contains("jane@example.com"), "{text}");
}
