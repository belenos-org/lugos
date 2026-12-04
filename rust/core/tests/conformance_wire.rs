// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The serde forms of lugos-core against the reference's wire fixtures (ADR 0018, sections 3
//! and 7).

use lugos_core::{AgentEvent, ModelStreamPart, StopReason, Usage};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

/// The event types and stream parts lugos-core reads so far; T13a adds the others.
const EVENT_TYPES: [&str; 5] = [
    "run.started",
    "step.started",
    "text.delta",
    "usage",
    "run.finished",
];
const PART_TYPES: [&str; 2] = ["text-delta", "finish"];

/// The cases of one wire fixture whose `type` is in `types` (every case when `types` is empty).
fn cases(name: &str, types: &[&str]) -> Vec<(String, Value)> {
    let path = format!(
        "{}/../../conformance/fixtures/wire/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(&path).expect("the wire fixture is readable");
    let fixture: Value = serde_json::from_str(&text).expect("the wire fixture is JSON");
    let mut found = Vec::new();
    for case in fixture["cases"].as_array().expect("cases is an array") {
        let value: Value = serde_json::from_str(case["json"].as_str().expect("json is a string"))
            .expect("a case is JSON");
        let kind = value
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if types.is_empty() || types.contains(&kind) {
            found.push((
                case["name"].as_str().expect("a case has a name").to_owned(),
                value,
            ));
        }
    }
    found
}

/// Deserializes `value` into `T` and serializes it back.
fn round_trip<T: DeserializeOwned + Serialize>(value: &Value) -> Result<Value, String> {
    let parsed: T = serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;
    serde_json::to_value(parsed).map_err(|error| error.to_string())
}

/// FR-LANG20: given the wire cases of the events run.started to run.finished that the text run
/// needs, of Usage and of the text-delta and finish stream parts, when each is deserialized with
/// serde_json into its type and serialized back, then its JSON is unchanged, a present null
/// output stays Some(Value::Null) and an absent one None, and an event of unknown type is an Err
#[test]
fn wire_cases_round_trip() {
    let events = cases("agent-event", &EVENT_TYPES);
    let parts = cases("model-stream-part", &PART_TYPES);
    let usages = cases("usage", &[]);
    assert_eq!((events.len(), parts.len(), usages.len()), (8, 3, 3));
    for (name, value) in &events {
        assert_eq!(
            round_trip::<AgentEvent>(value),
            Ok(value.clone()),
            "event {name}"
        );
    }
    for (name, value) in &parts {
        assert_eq!(
            round_trip::<ModelStreamPart>(value),
            Ok(value.clone()),
            "part {name}"
        );
    }
    for (name, value) in &usages {
        assert_eq!(
            round_trip::<Usage>(value),
            Ok(value.clone()),
            "usage {name}"
        );
    }

    let output = |kind: &str| {
        let (_, value) = events
            .iter()
            .find(|(name, _)| name == &format!("run.finished.output: {kind}"))
            .expect("the case exists");
        serde_json::from_value::<AgentEvent>(value.clone()).ok()
    };
    assert_eq!(
        [output("present"), output("null"), output("absent")],
        [
            Some(AgentEvent::RunFinished {
                stop_reason: StopReason::End,
                output: Some(json!("Shipped, arriving Thursday.")),
            }),
            Some(AgentEvent::RunFinished {
                stop_reason: StopReason::End,
                output: Some(Value::Null)
            }),
            Some(AgentEvent::RunFinished {
                stop_reason: StopReason::Interrupted,
                output: None
            }),
        ]
    );
    let unknown = json!({ "type": "run.paused", "runId": "id-1" });
    assert!(serde_json::from_value::<AgentEvent>(unknown).is_err());
}

/// A value of the wrong shape is an Err (divergence D-2).
#[test]
fn malformed_values_are_errors() {
    for value in [
        json!("run.started"),
        json!({ "type": "run.started", "runId": 1, "agent": "a" }),
        json!({ "type": "step.started", "step": "1" }),
        json!({ "type": "usage", "usage": { "inputTokens": 1 } }),
        json!({ "type": "run.finished", "stopReason": "later" }),
    ] {
        assert!(
            serde_json::from_value::<AgentEvent>(value.clone()).is_err(),
            "{value}"
        );
    }
    for value in [
        json!({ "type": "finish", "finishReason": { "unified": "done" } }),
        json!({ "type": "tool-call" }),
    ] {
        assert!(
            serde_json::from_value::<ModelStreamPart>(value.clone()).is_err(),
            "{value}"
        );
    }
}
