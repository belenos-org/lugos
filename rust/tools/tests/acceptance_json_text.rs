// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The size cap measures the reference's `JSON.stringify` text of a result, and its preview is a
//! prefix of that text. The expected texts were written by `JSON.stringify` in the reference's
//! runtime (Bun), not by the code under test; a `serde_json::Value` holds its keys sorted
//! (divergence D-9), so each object was given to `JSON.stringify` with its keys in that order.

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

/// Checks that a capped result counts `stringified` and previews a non-empty prefix of it.
fn assert_capped(value: Value, stringified: &str) {
    let result = truncated(&output_of(returning(value, 64))).expect("a truncated result");
    assert_eq!(
        (result.original_bytes, stringified.starts_with(&result.preview)),
        (stringified.len() as u64, true),
        "{}",
        result.preview
    );
    assert!(result.preview.len() > 3, "{}", result.preview);
}

#[test]
fn numbers_are_counted_as_the_reference_writes_them() {
    let mut items = vec![json!(1.0); 40];
    items.extend([json!(1e16), json!(1e-7)]);
    let stringified = format!("[{}10000000000000000,1e-7]", "1,".repeat(40));
    assert_capped(Value::Array(items), &stringified);
}

#[test]
fn array_index_keys_come_first_in_the_preview() {
    let value = json!({ "10": 1, "2": 2, "b": "x".repeat(80) });
    let stringified = format!(r#"{{"2":2,"10":1,"b":"{}"}}"#, "x".repeat(80));
    assert_capped(value, &stringified);
}
