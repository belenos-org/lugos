// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/context/test/acceptance/redaction-first-call.test.ts
//!
//! FR-CTX16 (M13; ADR 0016, section 9): redaction applies from the first model call of a run, so
//! the request the model receives first already has its untrusted texts redacted.

mod support;

use lugos_context::redaction;
use lugos_core::{Message, RunOptions, StopReason};
use lugos_testing::fake_model;
use serde_json::json;
use std::sync::Arc;
use support::{Settings, agent, answer, parts, run, stub};

const MARK: &str = "K-7731";

fn message(value: serde_json::Value) -> Message {
    serde_json::from_value(value).expect("a message")
}

/// given redaction(redact) with a redact that replaces a marker, and a run whose instructions and
/// user input hold the marker, when the run ends, then the request sent on model call 1 keeps the
/// system message unchanged and holds the user text with the marker replaced
#[test]
fn the_first_model_call_is_sent_redacted() {
    let redact = |text: &str, _| text.replace(MARK, "[id]");
    let input = json!({ MARK: { "id": MARK, "count": 2, "open": true } }).to_string();
    let first = parts(json!([
        { "type": "provider-data", "source": "test", "data": { "note": MARK } },
        { "type": "text-delta", "delta": format!("Looking up {MARK}.") },
        { "type": "tool-call", "callId": "c1", "name": "lookup", "input": input },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]));
    let model = Arc::new(fake_model(vec![first, answer("Done.")]));
    let description = format!("Looks up an order such as {MARK}.");
    let lookup =
        stub("lookup", &description, json!({ "c1": { "order": MARK, "items": [MARK, 3] } }));
    let settings = Settings {
        name: "support".to_owned(),
        instructions: Some(format!("Never repeat {MARK}.")),
        middleware: vec![redaction(Arc::new(redact))],
        max_steps: 2,
        ..Settings::default()
    };
    let agent = agent(model.clone(), vec![Arc::new(lookup)], settings);
    let (_, result) = run(&agent, &format!("Where is order {MARK}?"), RunOptions::default());
    assert_eq!(result.stop_reason, Some(StopReason::End));

    assert_eq!(
        model.requests()[0].messages.to_vec(),
        [
            message(json!({ "role": "system", "content": format!("Never repeat {MARK}.") })),
            message(
                json!({ "role": "user", "content": [{ "type": "text", "text": "Where is order [id]?" }] })
            ),
        ]
    );
}
