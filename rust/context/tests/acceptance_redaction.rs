// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/context/test/acceptance/redaction.test.ts
//!
//! FR-CTX16 (M13; ADR 0016, section 9): redaction applies the caller's function to the untrusted
//! texts of the prepared request, string leaf by string leaf, and to nothing else. A redacted
//! tool call's input is written again from a `serde_json::Value`, whose object keys are sorted
//! (divergence D-9): the reference keeps the model's order.

mod support;

use futures::FutureExt;
use futures::future;
use lugos_context::{RedactWhere, redact_messages, redaction};
use lugos_core::{Decision, History, Message, Middleware, RunOptions, StopReason};
use lugos_testing::fake_model;
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{Settings, agent, answer, parts, run, stub};

const MARK: &str = "K-7731";

fn message(value: serde_json::Value) -> Message {
    serde_json::from_value(value).expect("a message")
}

/// FR-CTX16: given redaction(redact) with a redact that replaces a marker and records where, and
/// a transcript holding the marker in the system message, user text, assistant text, a tool
/// call's input (as a string leaf and as an object key), a tool result's output, provider data
/// and a tool description, when the request is prepared, then the model receives the marker
/// replaced in user text, assistant text, the tool call's string leaf (its input still valid
/// JSON) and the tool result; the system message, the object key, provider data and the tool spec
/// are unchanged; state.messages still holds the marker; redactMessages gives the same messages
#[test]
fn redaction_replaces_the_marker_in_untrusted_texts_only() {
    let places: Arc<Mutex<Vec<RedactWhere>>> = Arc::default();
    let seen = places.clone();
    let redact = move |text: &str, place: RedactWhere| {
        if text.contains(MARK) {
            seen.lock().expect("unpoisoned").push(place);
        }
        text.replace(MARK, "[id]")
    };
    let input = json!({ MARK: { "id": MARK, "count": 2, "open": true } }).to_string();
    let first = parts(json!([
        { "type": "provider-data", "source": "test", "data": { "note": MARK } },
        { "type": "text-delta", "delta": format!("Looking up {MARK}.") },
        { "type": "tool-call", "callId": "c1", "name": "lookup", "input": input },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]));
    let model = Arc::new(fake_model(vec![first, answer("Done.")]));
    let transcripts: Arc<Mutex<Vec<History>>> = Arc::default();
    let recorded = transcripts.clone();
    let mut recorder = Middleware::default();
    recorder.before_model = Some(Arc::new(move |ctx| {
        recorded.lock().expect("unpoisoned").push(ctx.messages);
        future::ready(Ok(Decision::Proceed)).boxed()
    }));
    let description = format!("Looks up an order such as {MARK}.");
    let lookup =
        stub("lookup", &description, json!({ "c1": { "order": MARK, "items": [MARK, 3] } }));
    let settings = Settings {
        name: "support".to_owned(),
        instructions: Some(format!("Never repeat {MARK}.")),
        middleware: vec![recorder, redaction(Arc::new(redact.clone()))],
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
    let sent = model.requests()[1].messages.to_vec();
    // D-9: the input is written with its keys sorted.
    let redacted_input = r#"{"K-7731":{"count":2,"id":"[id]","open":true}}"#;
    assert_eq!(
        sent,
        [
            message(json!({ "role": "system", "content": format!("Never repeat {MARK}.") })),
            message(
                json!({ "role": "user", "content": [{ "type": "text", "text": "Where is order [id]?" }] })
            ),
            message(json!({
                "role": "assistant",
                "content": [
                    { "type": "provider-data", "source": "test", "data": { "note": MARK } },
                    { "type": "text", "text": "Looking up [id]." },
                    { "type": "tool-call", "callId": "c1", "name": "lookup", "input": redacted_input },
                ],
            })),
            message(json!({
                "role": "tool",
                "content": [{
                    "type": "tool-result", "callId": "c1", "name": "lookup", "kind": "value",
                    "output": { "order": "[id]", "items": ["[id]", 3] },
                }],
            })),
        ]
    );
    let tools = serde_json::to_value(&model.requests()[1].tools).expect("JSON");
    assert_eq!(
        tools,
        json!([{ "name": "lookup", "description": description, "inputSchema": { "type": "object" } }])
    );
    let mut places = places.lock().expect("unpoisoned").clone();
    places.sort_by_key(|place| place.as_str());
    places.dedup();
    let names: Vec<_> = places.iter().map(|place| place.as_str()).collect();
    assert_eq!(names, ["assistant", "tool.arguments", "tool.result", "user"]);

    let transcript = transcripts.lock().expect("unpoisoned")[1].clone();
    assert!(
        serde_json::to_string(&transcript[1..]).expect("JSON").contains(&format!("order {MARK}?"))
    );
    assert!(
        serde_json::to_string(&transcript[..])
            .expect("JSON")
            .contains(&format!(r#""order":"{MARK}""#))
    );
    assert_eq!(redact_messages(&transcript, &redact), sent);
}

/// given a tool call whose input is not JSON, when redactMessages walks it, then the input is
/// redacted as one text
#[test]
fn an_input_that_is_not_json_is_redacted_as_one_text() {
    let messages = [message(json!({
        "role": "assistant",
        "content": [{ "type": "tool-call", "callId": "c1", "name": "lookup", "input": format!("{{{MARK}") }],
    }))];
    assert_eq!(
        redact_messages(&messages, &|text, _| text.replace(MARK, "[id]")),
        [message(json!({
            "role": "assistant",
            "content": [{ "type": "tool-call", "callId": "c1", "name": "lookup", "input": "{[id]" }],
        }))]
    );
}
