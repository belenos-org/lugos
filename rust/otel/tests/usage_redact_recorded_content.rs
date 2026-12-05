// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/redact-recorded-content.test.ts
//!
//! Task: record message content in spans for debugging while keeping secrets out of the tracing
//! backend, with your own redaction function.

mod support;

use futures::executor::block_on;
use lugos_core::RunOptions;
use lugos_otel::{Content, Redact, RedactWhere, TraceOptions, traced_agent};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{RecordingTracer, agent_over, returning, turn};

/// Your detector: lugos ships none. Here, any run of exactly sixteen digits.
fn hide_cards(text: &str) -> String {
    let mut out = String::new();
    let mut digits = String::new();
    for char in text.chars().chain(['\n']) {
        if char.is_ascii_digit() {
            digits.push(char);
            continue;
        }
        out.push_str(if digits.len() == 16 { "[card]" } else { &digits });
        digits.clear();
        out.push(char);
    }
    out.pop();
    out
}

/// given tracedAgent with content 'span' and a redact that hides card numbers, when a run whose
/// input, tool arguments, tool result and answer hold a card number is traced, then no span holds
/// it, each content attribute holds the replacement, and redact learns where each text comes from
#[test]
fn no_span_holds_what_redact_hides() {
    let turns = vec![
        turn(json!([
            { "type": "tool-call", "callId": "c1", "name": "refund", "input": "{\"card\":\"4111111111111111\"}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "Refunded to 4111111111111111." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])),
    ];
    let refund = returning("refund", json!({ "card": "4111111111111111", "amount": 20 }));
    let agent = agent_over::<()>("billing", "fake:model", turns, vec![refund], 2);
    let seen: Arc<Mutex<Vec<RedactWhere>>> = Arc::default();
    let log = Arc::clone(&seen);
    let redact: Redact = Arc::new(move |text: &str, at: RedactWhere| {
        log.lock().expect("unpoisoned").push(at);
        hide_cards(text)
    });
    let tracer = RecordingTracer::default();
    let mut options = TraceOptions::new(tracer.clone());
    options.content = Content::Span;
    options.redact = Some(redact);

    let run =
        traced_agent(agent, options).run("Refund 4111111111111111, please.", RunOptions::default());
    block_on(run.expect("the run starts").result());

    let attributes: Vec<_> = tracer.spans().into_iter().map(|span| span.attributes).collect();
    assert!(!serde_json::to_string(&attributes).expect("JSON").contains("4111111111111111"));
    let tool = tracer.only("execute_tool refund");
    assert_eq!(tool.attr("gen_ai.tool.call.arguments"), json!({ "card": "[card]" }));
    assert_eq!(tool.attr("gen_ai.tool.call.result"), json!({ "card": "[card]", "amount": 20 }));
    let mut places: Vec<RedactWhere> = Vec::new();
    for place in seen.lock().expect("unpoisoned").iter() {
        if !places.contains(place) {
            places.push(*place);
        }
    }
    let expected = [
        RedactWhere::User,
        RedactWhere::ToolArguments,
        RedactWhere::ToolResult,
        RedactWhere::Assistant,
    ];
    assert_eq!(places, expected);
}
