// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/cap-the-size-of-a-tool-result.test.ts
//!
//! Task: cap the size of a tool result, so one tool call never floods the model's context. A
//! result whose JSON text exceeds `max_result_bytes` (in UTF-8 bytes) becomes a
//! `TruncatedResult`. A Rust string never splits a character, and a JSON object's keys are
//! sorted: the replacement's three keys are checked as a set.

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, Effect, ModelStreamPart, RunOptions, Tool, ToolOutput,
    define_agent,
};
use lugos_testing::fake_model;
use lugos_tools::{ToolDefinition, ToolInputSchema, TruncatedResult, define_tool};
use serde_json::{Value, json};
use std::sync::Arc;

/// Runs `tool` once through an agent and returns the output the model received.
fn output_of(tool: Arc<dyn Tool>) -> Value {
    let name = tool.spec().name;
    let script: Vec<Vec<ModelStreamPart>> = serde_json::from_value(json!([
        [
            { "type": "tool-call", "callId": "call-1", "name": name, "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ],
        [{ "type": "finish", "finishReason": { "unified": "stop" } }],
    ]))
    .expect("stream parts");
    let mut options = AgentOptions::default();
    options.name = "exporter".to_owned();
    options.tools = vec![tool];
    let agent =
        define_agent(Arc::new(fake_model(script)), Budget::new(3), options).expect("an agent");
    let run = agent.run("Export.", RunOptions::default()).expect("a run");
    let events: Vec<AgentEvent> = block_on(run.collect());
    events
        .into_iter()
        .find_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.output),
            _ => None,
        })
        .expect("a tool result")
}

/// A tool that returns `value`, capped at `max_result_bytes`.
fn returning(value: Value, max_result_bytes: usize) -> Arc<dyn Tool> {
    let input = ToolInputSchema::new(
        json!({ "type": "object" }).as_object().cloned().expect("an object"),
        Ok,
    );
    let mut definition = ToolDefinition::new(
        "export_catalogue",
        "Export the catalogue.",
        input,
        Effect::Read,
        move |_: Value, _ctx| futures::future::ready(Ok(ToolOutput::Value(value.clone()))).boxed(),
    );
    definition.max_result_bytes = Some(max_result_bytes);
    define_tool(definition).expect("a valid tool")
}

/// How an application recognises a truncated result.
fn truncated(value: &Value) -> Option<TruncatedResult> {
    serde_json::from_value(value.clone()).ok().filter(|result: &TruncatedResult| result.truncated)
}

/// given a tool with maxResultBytes, when its result fits, is exactly the cap, or is nothing, then
/// the model receives it unchanged
#[test]
fn a_result_within_the_cap_is_unchanged() {
    let small = json!(["book 0", "book 1"]);
    assert_eq!(output_of(returning(small.clone(), 64)), small);

    let exact = json!("x".repeat(62)); // its JSON text, with the two quotes, is exactly 64 bytes
    assert_eq!(exact.to_string().len(), 64);
    assert_eq!(output_of(returning(exact.clone(), 64)), exact);

    assert_eq!(output_of(returning(Value::Null, 64)), Value::Null); // a tool that returns nothing
}

/// given a result whose text is short in characters but over the cap in UTF-8 bytes, when it is
/// returned, then it is truncated, with originalBytes counted in bytes
#[test]
fn the_cap_counts_utf8_bytes() {
    let masks = json!("🎭".repeat(20)); // 20 characters, 80 UTF-8 bytes
    let output = output_of(returning(masks.clone(), 64));

    let result = truncated(&output).expect("a truncated result");
    assert_eq!(result.original_bytes, masks.to_string().len() as u64);
}

/// FR-TL4: given a result larger than maxResultBytes, with multi-byte and escape-heavy text, when
/// it is returned, then the model receives { truncated, originalBytes, preview }: valid JSON within
/// the cap once serialized, whose preview is the longest prefix of the JSON text that fits and
/// never splits a character
#[test]
fn a_larger_result_becomes_the_longest_preview_that_fits() {
    let texts =
        ["é🎭字".repeat(200), "\"\\\n\t\u{1}".repeat(200), "a🎭\"\\".repeat(150), "🎭".repeat(300)];
    for text in texts {
        // A sweep of caps, so that some cut lands inside a character and inside an escape.
        for max_result_bytes in 64..140 {
            let output = output_of(returning(json!({ "text": text }), max_result_bytes));
            let json = json!({ "text": text }).to_string();
            let result = truncated(&output).expect("a truncated result");

            let mut keys: Vec<&String> = output.as_object().expect("an object").keys().collect();
            keys.sort();
            assert_eq!(keys, ["originalBytes", "preview", "truncated"]);
            assert_eq!(result.original_bytes, json.len() as u64);
            assert!(output.to_string().len() <= max_result_bytes);
            assert!(json.starts_with(&result.preview));
            let next = json[result.preview.len()..].chars().next().expect("a next character");
            let mut longer = output.clone();
            longer["preview"] = json!(format!("{}{next}", result.preview));
            assert!(longer.to_string().len() > max_result_bytes);
        }
    }
}
