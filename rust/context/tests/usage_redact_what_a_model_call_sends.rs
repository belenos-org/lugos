// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/context/test/usage/redact-what-a-model-call-sends.test.ts
//!
//! Task: keep personal data out of what a model call sends, with your own redaction function,
//! while the run's transcript keeps the original.
//! Guide: docs/guides/context.md, "The steps" and "Failure cases".

mod support;

use lugos_context::{Redact, RedactWhere, redact_messages, redaction};
use lugos_core::{Message, RunOptions};
use lugos_testing::fake_model;
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{Settings, agent, answer, call, run, stub};

/// Your detector: lugos ships none. Here, any e-mail address: a word with an `@` and a dot after
/// it, made of letters, digits and `._%+-`.
fn redact(text: &str, _: RedactWhere) -> String {
    let address = |c: char| c.is_alphanumeric() || "._%+-@".contains(c);
    let mut out = String::new();
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut String| {
        let is_email = word.split_once('@').is_some_and(|(name, domain)| {
            !name.is_empty() && domain.trim_end_matches('.').contains('.')
        });
        let trailing = if is_email && word.ends_with('.') { "." } else { "" };
        out.push_str(if is_email { "[email]" } else { word });
        out.push_str(trailing);
        word.clear();
    };
    for c in text.chars() {
        if address(c) {
            word.push(c);
        } else {
            flush(&mut word, &mut out);
            out.push(c);
        }
    }
    flush(&mut word, &mut out);
    out
}

/// given an agent with redaction(redact) as its last middleware and a user message holding an
/// e-mail address, when the run makes its model calls, then the model receives the address
/// replaced in the user text and in the tool result, and the run result keeps the original
/// answer
#[test]
fn the_model_never_receives_the_address() {
    let model = Arc::new(fake_model(vec![
        call("c1", "customer", r#"{"id":"42"}"#),
        answer("Your account is active."),
    ]));
    let customer = stub(
        "customer",
        "Reads a customer record.",
        json!({ "c1": { "id": "42", "email": "ada@example.org", "status": "active" } }),
    );
    let settings = Settings {
        name: "support".to_owned(),
        instructions: Some("Answer account questions.".to_owned()),
        middleware: vec![redaction(Arc::new(redact))],
        max_steps: 2,
        ..Settings::default()
    };
    let agent = agent(model.clone(), vec![Arc::new(customer)], settings);

    let (_, result) =
        run(&agent, "I am ada@example.org, is my account active?", RunOptions::default());

    assert_eq!(result.output, Some(json!("Your account is active.")));
    let sent = serde_json::to_string(&model.requests()[1].messages).expect("JSON");
    assert!(!sent.contains("ada@example.org"));
    assert!(sent.contains("I am [email], is my account active?"));
    assert!(sent.contains(r#""email":"[email]""#));
    // The system message is your own instructions: it is never redacted.
    assert_eq!(
        model.requests()[1].messages[0],
        Message::System { content: "Answer account questions.".to_owned() }
    );
}

/// given a transcript for your own summarizer, when redactMessages walks it, then each text is
/// redacted with where it comes from, and a tool call's input stays valid JSON
#[test]
fn redact_messages_walks_a_transcript() {
    let seen: Arc<Mutex<Vec<RedactWhere>>> = Arc::default();
    let transcript: Vec<Message> = serde_json::from_value(json!([
        { "role": "user", "content": [{ "type": "text", "text": "Mail bob@example.org." }] },
        {
            "role": "assistant",
            "content": [
                { "type": "text", "text": "Sending." },
                { "type": "tool-call", "callId": "c1", "name": "send", "input": r#"{"to":"bob@example.org"}"# },
            ],
        },
        {
            "role": "tool",
            "content": [{ "type": "tool-result", "callId": "c1", "name": "send", "kind": "value", "output": "sent" }],
        },
    ]))
    .expect("messages");

    let record = seen.clone();
    let recording: Redact = Arc::new(move |text, place| {
        record.lock().expect("unpoisoned").push(place);
        redact(text, place)
    });
    let redacted = redact_messages(&transcript, &*recording);

    assert_eq!(
        serde_json::to_value(&redacted[0]).expect("JSON"),
        json!({ "role": "user", "content": [{ "type": "text", "text": "Mail [email]." }] })
    );
    assert_eq!(
        serde_json::to_value(&redacted[1]).expect("JSON")["content"][1],
        json!({ "type": "tool-call", "callId": "c1", "name": "send", "input": r#"{"to":"[email]"}"# })
    );
    let places: Vec<_> =
        seen.lock().expect("unpoisoned").iter().map(|place| place.as_str()).collect();
    assert_eq!(places, ["user", "assistant", "tool.arguments", "tool.result"]);
}
