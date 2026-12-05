// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/redact.test.ts
//!
//! FR-CTX17 (plan.md, M13; ADR 0016, section 9): with content `Span`, the caller's `redact` is
//! applied at the four sites where content is recorded; with content `None` it is never called.

mod support;

use futures::executor::block_on;
use lugos_core::{RunOptions, StopReason};
use lugos_otel::{Content, Redact, RedactWhere, TraceOptions, traced_agent};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{RecordingTracer, agent_over, reply, returning, tokens};

const MARK: &str = "K-7731";
const CONTENT: [&str; 4] = [
    "gen_ai.input.messages",
    "gen_ai.output.messages",
    "gen_ai.tool.call.arguments",
    "gen_ai.tool.call.result",
];

/// The agent and tool spans' attributes of a run whose input, tool call, tool result and output
/// hold the marker, traced with `content` and `redact`.
fn traced(content: Content, redact: Option<Redact>) -> (Value, Value) {
    let tracer = RecordingTracer::default();
    let arguments = json!({ MARK: [MARK, 2] }).to_string();
    let turns = vec![
        reply(&[], &[("c1", "lookup", &arguments)], tokens()),
        reply(&[&format!("Order {MARK} has shipped.")], &[], tokens()),
    ];
    let lookup = returning("lookup", json!({ "order": MARK, "shipped": true }));
    let mut options = TraceOptions::new(tracer.clone());
    options.content = content;
    options.redact = redact;
    let agent =
        traced_agent(agent_over::<()>("reader", "fake:model", turns, vec![lookup], 5), options);
    let run =
        agent.run(format!("Where is {MARK}?"), RunOptions::default()).expect("the run starts");
    assert_eq!(block_on(run.result()).stop_reason, Some(StopReason::End));
    let attributes = |name: &str| Value::Object(tracer.only(name).attributes);
    (attributes("invoke_agent reader"), attributes("execute_tool lookup"))
}

fn message(role: &str, text: &str) -> Value {
    json!([{ "role": role, "parts": [{ "type": "text", "content": text }] }])
}

/// FR-CTX17: given tracedAgent with content 'span' and redact, then content 'none' and redact,
/// then content 'span' with no redact, when a run whose input, tool call, tool result and output
/// hold a marker is traced, then with redact the four content attributes hold the marker replaced
/// and redact received 'user', 'tool.arguments', 'tool.result' and 'assistant'; with content
/// 'none' redact is never called and no content attribute is set; with no redact the attributes
/// are as before
#[test]
fn redact_is_applied_where_content_is_recorded() {
    let seen: Arc<Mutex<Vec<RedactWhere>>> = Arc::default();
    let log = Arc::clone(&seen);
    let redact: Redact = Arc::new(move |text: &str, at: RedactWhere| {
        log.lock().expect("unpoisoned").push(at);
        text.replace(MARK, "[id]")
    });

    let (run, tool) = traced(Content::Span, Some(Arc::clone(&redact)));
    assert_eq!(run["gen_ai.input.messages"], message("user", "Where is [id]?"));
    assert_eq!(run["gen_ai.output.messages"], message("assistant", "Order [id] has shipped."));
    // Leaf by leaf: the object key is kept, numbers too.
    assert_eq!(tool["gen_ai.tool.call.arguments"], json!({ MARK: ["[id]", 2] }));
    assert_eq!(tool["gen_ai.tool.call.result"], json!({ "order": "[id]", "shipped": true }));
    let mut places = seen.lock().expect("unpoisoned").clone();
    places.dedup();
    let expected = [
        RedactWhere::User,
        RedactWhere::ToolArguments,
        RedactWhere::ToolResult,
        RedactWhere::Assistant,
    ];
    assert_eq!(places, expected);

    seen.lock().expect("unpoisoned").clear();
    let (run, tool) = traced(Content::None, Some(redact));
    assert!(seen.lock().expect("unpoisoned").is_empty());
    for key in CONTENT {
        assert_eq!((&run[key], &tool[key]), (&Value::Null, &Value::Null));
    }

    let (run, tool) = traced(Content::Span, None);
    assert_eq!(run["gen_ai.input.messages"], message("user", &format!("Where is {MARK}?")));
    assert_eq!(
        run["gen_ai.output.messages"],
        message("assistant", &format!("Order {MARK} has shipped."))
    );
    assert_eq!(tool["gen_ai.tool.call.arguments"], json!({ MARK: [MARK, 2] }));
    assert_eq!(tool["gen_ai.tool.call.result"], json!({ "order": MARK, "shipped": true }));
}
