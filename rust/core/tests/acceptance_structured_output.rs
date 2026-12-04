// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/structured-output.test.ts
//!
//! Structured output. The reference's Standard Schema validator is an [`OutputSchema`] check; the
//! typed output is read with serde from the result's JSON value.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, Budget, ModelStreamPart, OutputSchema, ResponseFormat, RunOptions, RunResult,
    define_agent,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{ScriptedModel, object, settings, text};

#[derive(Debug, Deserialize)]
struct Answer {
    answer: f64,
}

fn answer_schema() -> serde_json::Map<String, Value> {
    object(json!({
        "type": "object",
        "properties": { "answer": { "type": "number" } },
        "required": ["answer"],
    }))
}

/// An agent whose `output` is a JSON Schema plus a check; returns its model and its run's events
/// with its result.
fn answering(turns: Vec<Vec<ModelStreamPart>>) -> (Arc<ScriptedModel>, Vec<AgentEvent>, RunResult) {
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = settings::<()>("oracle");
    options.output = Some(OutputSchema::new(answer_schema(), |value| {
        if value["answer"].is_number() {
            Ok(json!({ "answer": value["answer"] }))
        } else {
            Err(vec!["answer must be a number".to_owned()])
        }
    }));
    let agent = define_agent(model.clone(), Budget::new(2), options).expect("a valid agent");
    let mut run = agent.run("What is the answer?", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    let result = block_on(run.result());
    (model, events, result)
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-S1: given an agent with an output schema, when the run ends, then the request carries
/// responseFormat: json with the schema. A valid answer gives a typed result.output; an invalid one
/// gives run.error with code: 'output_invalid'
#[test]
fn structured_output_valid_and_invalid() {
    let (model, valid_events, result) = answering(vec![text(&["{\"answer\":", " 42}"])]);
    assert_eq!(model.sent()[0].response_format, ResponseFormat::Json { schema: answer_schema() });
    assert_eq!(result.stop_reason, Some(lugos_core::StopReason::End));
    assert_eq!(result.output, Some(json!({ "answer": 42 })));
    let typed: Answer =
        serde_json::from_value(result.output.clone().expect("an output")).expect("typed");
    assert!((typed.answer - 42.0).abs() < f64::EPSILON);

    let mut invalid_lines = Vec::new();
    for (text_of, reason) in [
        ("The answer is 42.", "not valid JSON"),
        ("{\"answer\":\"42\"}", "answer must be a number"),
    ] {
        let (invalid, events, result) =
            answering(vec![text(&[text_of]), text(&["{\"answer\":42}"])]);
        let ends: Vec<&AgentEvent> = events
            .iter()
            .filter(|event| {
                matches!(event, AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. })
            })
            .collect();
        assert_eq!(ends, vec![events.last().expect("an event")]);
        let AgentEvent::RunError { error } = events.last().expect("an event") else {
            panic!("not a run.error")
        };
        assert_eq!(error.name, "LugosError");
        assert_eq!(error.code.as_deref(), Some("output_invalid"));
        assert!(error.message.contains(reason), "{}", error.message);
        assert_eq!(
            result.error.as_ref().and_then(|error| error.code.as_deref()),
            Some("output_invalid")
        );
        assert_eq!(invalid.sent().len(), 1);
        if reason == "answer must be a number" {
            invalid_lines = events.iter().map(|event| json!(event)).collect();
            invalid_lines.push(json!({ "result": result }));
        }
    }

    // The events and the last result are the code fixture's (FR-LANG21): the valid run, then the
    // run whose answer is not a number.
    let mut lines: Vec<Value> = valid_events.iter().map(|event| json!(event)).collect();
    lines.extend(invalid_lines);
    assert_eq!(lines, fixture("structured-output/invalid-answer.jsonl"));
}
