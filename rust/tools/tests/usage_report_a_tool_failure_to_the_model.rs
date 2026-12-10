// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/report-a-tool-failure-to-the-model.test.ts
//!
//! Task: report an expected failure to the model with a code, without failing. In Rust the type
//! tells a coded error from a value: `ToolOutput::Error` against `ToolOutput::Value`.

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, Effect, ModelStreamPart, RunOptions, Tool, ToolError,
    ToolErrorCode, ToolOutput, ToolResult, ToolResultKind, define_agent,
};
use lugos_testing::fake_model;
use lugos_tools::{ToolDefinition, ToolInputSchema, ToolValidator, define_tool};
use serde_json::{Value, json};
use std::sync::Arc;

/// FR-RV1: given a tool with an output schema and a size cap that returns toolError('tool_failed',
/// …), and one that returns a plain { code, message } object, when the model calls both, then the
/// first error reaches the model unchanged, past the schema and the cap, the plain object is a
/// value its schema refuses (output_invalid), and isToolError tells them apart
#[test]
fn a_coded_error_reaches_the_model_unchanged() {
    // The message is longer than the size cap of 64 bytes: a coded error is never truncated.
    let message = "The catalogue is down; the library restarts it every night at two.";
    let plain = json!({ "code": "tool_failed", "message": message });
    let titled: ToolValidator = Arc::new(|value: Value| {
        let checked = match value.get("title") {
            Some(Value::String(_)) => Ok(value),
            _ => Err(vec!["title must be a string".to_owned()]),
        };
        futures::future::ready(Ok(checked)).boxed()
    });
    let fetching = |name: &str, returned: ToolOutput| -> Arc<dyn Tool> {
        let input = ToolInputSchema::new(
            json!({ "type": "object" }).as_object().cloned().expect("an object"),
            Ok,
        );
        let mut definition = ToolDefinition::new(
            name,
            "Fetch a book page.",
            input,
            Effect::Read,
            move |_: Value, _ctx| futures::future::ready(Ok(returned.clone())).boxed(),
        );
        (definition.output, definition.max_result_bytes) = (Some(Arc::clone(&titled)), Some(64));
        define_tool(definition).expect("a valid tool")
    };
    let coded = fetching(
        "fetch_coded",
        ToolOutput::Error(ToolError::new(ToolErrorCode::ToolFailed, message)),
    );
    let pretending = fetching("fetch_plain", ToolOutput::Value(plain.clone()));
    let script: Vec<Vec<ModelStreamPart>> = serde_json::from_value(json!([
        [
            { "type": "tool-call", "callId": "call-1", "name": "fetch_coded", "input": "{}" },
            { "type": "tool-call", "callId": "call-2", "name": "fetch_plain", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ],
        [
            { "type": "text-delta", "delta": "The catalogue is down, try later." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ],
    ]))
    .expect("stream parts");
    let mut options = AgentOptions::default();
    options.name = "pages".to_owned();
    options.tools = vec![coded, pretending];
    let agent =
        define_agent(Arc::new(fake_model(script)), Budget::new(3), options).expect("an agent");

    let events: Vec<AgentEvent> =
        block_on(agent.run("Fetch the page.", RunOptions::default()).expect("a run").collect());
    let results: Vec<ToolResult> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect();

    let first = ToolResult {
        call_id: "call-1".to_owned(),
        name: "fetch_coded".to_owned(),
        kind: ToolResultKind::Error,
        output: plain,
        content: None,
    };
    assert_eq!(results[0], first);
    assert_eq!((results[1].call_id.as_str(), results[1].kind), ("call-2", ToolResultKind::Error));
    assert_eq!(results[1].output["code"], "output_invalid");
}
