// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/acceptance/todo-tool.test.ts
//!
//! FR-CTX19 (ADR 0016, section 10): `todo_tool` replaces the whole list at each call, keeps it only
//! in tool results, and its middleware denies parallel calls. The scenario is the event fixture's
//! (FR-LANG21), compared line by line.

mod support;

use lugos_core::{
    AgentOptions, Budget, Effect, Message, RunOptions, ToolResult, ToolResultKind, define_agent,
};
use lugos_testing::fake_model;
use lugos_tools::{TodoOptions, todo_tool};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{call_turn, collect, fixture, lines_of, results_in, text_turn};

fn writes(calls: &[(&str, Value)]) -> Vec<lugos_core::ModelStreamPart> {
    let calls: Vec<(&str, &str, Value)> =
        calls.iter().map(|(id, todos)| (*id, "write_todos", json!({ "todos": todos }))).collect();
    call_turn(&calls, None)
}

/// FR-CTX19: given todoTool() in an agent with its middleware, when the model calls it with a list
/// of three items, then two, then twice in one reply, then with a status done, then the first two
/// results are exactly the lists sent, both parallel calls are denied and neither runs, the
/// invalid status gives input_invalid, the tool's effect is read and it is idempotent, and no
/// system message changes during the run
#[test]
fn the_todo_list_is_replaced_and_parallel_calls_are_denied() {
    let three = json!([
        { "content": "Read the brief", "status": "completed" },
        { "content": "Draft the plan", "status": "in_progress" },
        { "content": "Send it", "status": "pending" },
    ]);
    let two = json!([
        { "content": "Draft the plan", "status": "completed" },
        { "content": "Send it", "status": "in_progress" },
    ]);
    let model = Arc::new(fake_model(vec![
        writes(&[("c1", three.clone())]),
        writes(&[("c2", two.clone())]),
        writes(&[("c3", json!([])), ("c4", two.clone())]),
        writes(&[("c5", json!([{ "content": "Send it", "status": "done" }]))]),
        text_turn("Sent.", None),
    ]));
    let todos = todo_tool::<()>(TodoOptions::default());
    let mut options = AgentOptions::default();
    options.name = "planner".to_owned();
    options.instructions = Some("Plan, then act.".to_owned());
    options.tools = vec![Arc::clone(&todos.tool)];
    options.middleware = vec![todos.middleware];
    options.clock = Some(Arc::new(lugos_testing::fixed_clock(0, 1)));
    options.ids = Some(Arc::new(lugos_testing::sequential_ids("id-")));
    let agent = define_agent(model.clone(), Budget::new(6), options).expect("a valid agent");

    let events = collect(agent.run("Send the plan.", RunOptions::default()).expect("a run"));
    let results = results_in(&events);
    let result = lugos_core::RunResult::from_events(&events);

    assert_eq!(todos.tool.spec().name, "write_todos");
    assert_eq!(todos.tool.effect(), Effect::Read);
    assert!(todos.tool.idempotent());
    let value = |call_id: &str, output: &Value| ToolResult {
        call_id: call_id.to_owned(),
        name: "write_todos".to_owned(),
        kind: ToolResultKind::Value,
        output: output.clone(),
        content: None,
    };
    assert_eq!(results[..2], [value("c1", &three), value("c2", &two)]);
    let kinds: Vec<(&str, ToolResultKind)> =
        results[2..4].iter().map(|result| (result.call_id.as_str(), result.kind)).collect();
    assert_eq!(kinds, [("c3", ToolResultKind::Denied), ("c4", ToolResultKind::Denied)]);
    assert_eq!((results[4].call_id.as_str(), results[4].kind), ("c5", ToolResultKind::Error));
    assert_eq!(results[4].output["code"], "input_invalid");
    assert_eq!(result.output, Some(json!("Sent.")));
    for request in model.requests() {
        let system: Vec<&Message> =
            request.messages.iter().filter(|m| matches!(m, Message::System { .. })).collect();
        assert_eq!(system, [&Message::System { content: "Plan, then act.".to_owned() }]);
    }
    assert_eq!(lines_of(&events), fixture("todo-tool/lists-and-parallel-calls"));
}
