// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port `packages/tools/test/unit/tool-content.test.ts` at M21's pin move (ADR 0026 §7).
//!
//! Tool content from `define_tool` (ADR 0025 §4, ADR 0026 §1): the output schema validates its
//! `output` only, and its parts go as they are.

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, Budget, Effect, ModelStreamPart, RunOptions, Tool, ToolResult,
    UserPart, define_agent, tool_content,
};
use lugos_testing::fake_model;
use lugos_tools::{ToolDefinition, ToolInputSchema, ToolValidator, define_tool};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

const PNG_DATA: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

fn parts() -> Vec<UserPart> {
    serde_json::from_value(json!([
        { "type": "text", "text": "Shelf B12." },
        { "type": "image", "mediaType": "image/png", "data": PNG_DATA },
    ]))
    .expect("parts")
}

/// The result the model receives for one call of `tool`.
fn result_of(tool: Arc<dyn Tool>) -> Value {
    let name = tool.spec().name;
    let script: Vec<Vec<ModelStreamPart>> = serde_json::from_value(json!([
        [
            { "type": "tool-call", "callId": "c1", "name": name, "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ],
        [
            { "type": "text-delta", "delta": "Done." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ],
    ]))
    .expect("stream parts");
    let mut options = AgentOptions::default();
    options.name = "shelf".to_owned();
    options.tools = vec![tool];
    let agent = define_agent(Arc::new(fake_model(script)), Budget::new(3), options).expect("agent");
    let events: Vec<AgentEvent> =
        block_on(agent.run("Go.", RunOptions::default()).expect("a run").collect());
    let result: Option<ToolResult> = events.into_iter().find_map(|event| match event {
        AgentEvent::ToolResult { result } => Some(result),
        _ => None,
    });
    serde_json::to_value(result.expect("a tool result")).expect("JSON")
}

/// `{ shelf: string }`, trimmed, as the reference's schema; each value it sees is kept in `seen`.
fn shelf(seen: Arc<Mutex<Vec<Value>>>) -> ToolValidator {
    Arc::new(move |value: Value| {
        seen.lock().expect("unpoisoned").push(value.clone());
        let checked = match value["shelf"].as_str() {
            Some(shelf) => Ok(json!({ "shelf": shelf.trim() })),
            None => Err(vec!["shelf: expected a string".to_owned()]),
        };
        futures::future::ready(Ok(checked)).boxed()
    })
}

fn scan(
    output: Value,
    check: Option<ToolValidator>,
    max_result_bytes: Option<usize>,
) -> Arc<dyn Tool> {
    let input = ToolInputSchema::new(
        json!({ "type": "object" }).as_object().cloned().expect("an object"),
        Ok,
    );
    let mut definition = ToolDefinition::new(
        "scan",
        "Scans a shelf.",
        input,
        Effect::Read,
        move |_: Value, _ctx| {
            futures::future::ready(Ok(tool_content(parts(), output.clone()))).boxed()
        },
    );
    definition.output = check;
    definition.max_result_bytes = max_result_bytes;
    define_tool(definition).expect("a valid tool")
}

/// FR-MED9: given a defineTool with an output schema whose execute returns tool content, with a
/// valid output and then an invalid one, when the tool runs, then the schema validates the output
/// only: the valid one gives a content result with the validated output and the parts, the
/// invalid one output_invalid
#[test]
fn the_output_schema_validates_the_output_of_tool_content_only() {
    let seen = Arc::default();
    let valid = result_of(scan(json!({ "shelf": "  B12  " }), Some(shelf(seen)), None));
    assert_eq!(
        valid,
        json!({
            "callId": "c1", "name": "scan", "kind": "content", "output": { "shelf": "B12" },
            "content": serde_json::to_value(parts()).expect("JSON"),
        })
    );
    let invalid = result_of(scan(json!({ "shelf": 12 }), Some(shelf(Arc::default())), None));
    assert_eq!(
        (&invalid["kind"], &invalid["output"]["code"]),
        (&json!("error"), &json!("output_invalid"))
    );
}
