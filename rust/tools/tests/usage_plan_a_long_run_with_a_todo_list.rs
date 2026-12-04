// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/plan-a-long-run-with-a-todo-list.test.ts
//!
//! Task: let a model that does not plan on its own keep a todo list during a long run. The tool is
//! opt-in and costs tokens at each update: add it only where it helps. Give the agent both the
//! tool and its middleware: the middleware denies a reply that calls the tool twice.

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, ModelStreamPart, RunOptions, RunResult, ToolResultKind,
    define_agent,
};
use lugos_testing::fake_model;
use lugos_tools::{TodoOptions, todo_tool};
use serde_json::{Value, json};
use std::sync::Arc;

/// given todoTool in an agent with its middleware, when the model writes its list, then calls the
/// tool twice in one reply, then the tool result is the list sent and both parallel calls are
/// denied
#[test]
fn a_todo_list_lives_in_the_transcript() {
    let plan = json!([
        { "content": "Find the book", "status": "completed" },
        { "content": "Reserve it", "status": "in_progress" },
    ]);
    let todos = todo_tool::<()>(TodoOptions::default());
    let name = todos.tool.spec().name;
    let turn = |parts: Value| -> Vec<ModelStreamPart> {
        serde_json::from_value(parts).expect("stream parts")
    };
    let model = fake_model(vec![
        turn(json!([
            { "type": "tool-call", "callId": "c1", "name": name, "input": json!({ "todos": plan }).to_string() },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        // The order of two lists sent in one reply would be ambiguous: both are denied.
        turn(json!([
            { "type": "tool-call", "callId": "c2", "name": name, "input": "{\"todos\":[]}" },
            { "type": "tool-call", "callId": "c3", "name": name, "input": "{\"todos\":[]}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "Reserved." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])),
    ]);
    let mut options = AgentOptions::default();
    options.name = "librarian".to_owned();
    options.tools = vec![Arc::clone(&todos.tool)];
    options.middleware = vec![todos.middleware];
    let librarian = define_agent(Arc::new(model), Budget::new(4), options).expect("a valid agent");

    let run = librarian.run("Reserve the book I asked about.", RunOptions::default());
    let events: Vec<AgentEvent> = block_on(run.expect("the run starts").collect());
    let results: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect();

    // The list lives only in the transcript: the default name is write_todos.
    let kinds: Vec<(&str, ToolResultKind)> =
        results.iter().map(|result| (result.call_id.as_str(), result.kind)).collect();
    assert_eq!(
        kinds,
        [
            ("c1", ToolResultKind::Value),
            ("c2", ToolResultKind::Denied),
            ("c3", ToolResultKind::Denied)
        ]
    );
    assert_eq!(results[0].output, plan);
    assert_eq!(name, "write_todos");
    assert_eq!(RunResult::from_events(&events).output, Some(json!("Reserved.")));
}
