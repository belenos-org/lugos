// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A JSON output recorded as message content is the reference's `JSON.stringify` text
//! (`packages/otel/src/domain/spans.ts` writes `JSON.stringify(content)` as the text part). The
//! expected text was written by `JSON.stringify` in the reference's runtime (Bun), not by the code
//! under test; a `serde_json::Value` holds its keys sorted (divergence D-9), so the object was
//! given to `JSON.stringify` with its keys in that order.

mod support;

use lugos_core::RunOptions;
use lugos_otel::{Content, TraceOptions, traced_agent};
use lugos_testing::fixed_clock;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{RecordingTracer, Replayed, collect, event};

#[test]
fn a_json_output_is_recorded_as_its_json_stringify_text() {
    let output = json!({ "10": 1e16, "2": 1e-7, "i": 1_u64 << 60, "n": 1.0 });
    let events: Vec<Value> = vec![
        json!({ "type": "run.started", "runId": "run-1", "agent": "reader", "model": "p:m" }),
        json!({ "type": "run.finished", "stopReason": "end", "output": output }),
    ];
    let tracer = RecordingTracer::default();
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(fixed_clock(1000, 1)));
    options.content = Content::Span;
    let events = events.into_iter().map(event).collect();
    let agent = traced_agent(Replayed { name: "reader".to_owned(), events }, options);
    collect(agent.run("Q", RunOptions::new(())).expect("the run starts"));
    let recorded: Vec<Value> = tracer
        .spans()
        .iter()
        .map(|span| span.attr("gen_ai.output.messages"))
        .filter(|value| !value.is_null())
        .collect();
    let text = r#"{"2":1e-7,"10":10000000000000000,"i":1152921504606847000,"n":1}"#;
    let messages = json!([{ "role": "assistant", "parts": [{ "type": "text", "content": text }] }]);
    assert_eq!(recorded, vec![messages]);
}
