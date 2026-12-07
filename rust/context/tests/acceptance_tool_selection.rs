// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/context/test/acceptance/tool-selection.test.ts
//!
//! FR-CTX15 (M13; ADR 0016, section 8): `tool_selection` offers the tools `select` names, the
//! `always` names and the end tool, in the agent's order; a hidden tool the model calls is
//! refused.

mod support;

use futures::FutureExt;
use futures::future;
use lugos_context::{ToolSelectionOptions, tool_selection};
use lugos_core::{AgentEvent, RunOptions, StepContext, StopReason, Tool, ToolResult, ToolSpec};
use lugos_testing::fake_model;
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{Settings, Stub, agent, call, run, stub, tool_names};

/// What `select` saw: the run id, the step, whether the signal was aborted, the tool names.
type Seen = (String, u64, bool, Vec<String>);

/// FR-CTX15: given toolSelection with a select returning ['c', 'x'] for tools a, b, c, d,
/// always: ['a'] and endOn: 'b', and a model that calls d, then answers through b, when a run is
/// made, then the request's tools are a, b, c in the agent's order, the call to d is refused with
/// tool_not_offered and d never runs, and select receives the hook context and the planned tools
#[test]
fn tool_selection_offers_the_selected_tools_in_the_agents_order() {
    let executed: Arc<Mutex<Vec<String>>> = Arc::default();
    let tool = |name: &str| -> Arc<dyn Tool> {
        let description = format!("The {name} tool.");
        let tool =
            Stub { echo: true, executed: executed.clone(), ..stub(name, &description, json!({})) };
        Arc::new(tool)
    };
    let seen: Arc<Mutex<Vec<Seen>>> = Arc::default();
    let record = seen.clone();
    let select = move |ctx: &StepContext, tools: &[ToolSpec]| {
        let names = tools.iter().map(|spec| spec.name.clone()).collect();
        let entry = (ctx.run_id.clone(), ctx.step, ctx.signal.is_aborted(), names);
        record.lock().expect("unpoisoned").push(entry);
        future::ready(Ok(vec!["c".to_owned(), "x".to_owned()])).boxed()
    };
    let model =
        Arc::new(fake_model(vec![call("c1", "d", "{}"), call("c2", "b", r#""the answer""#)]));
    let mut options = ToolSelectionOptions::new(select);
    (options.always, options.end_on) = (vec!["a".to_owned()], Some("b".to_owned()));
    let settings = Settings {
        name: "selective".to_owned(),
        end_on: Some("b".to_owned()),
        middleware: vec![tool_selection(options)],
        max_steps: 3,
        ..Settings::default()
    };
    let agent = agent(model.clone(), vec![tool("a"), tool("b"), tool("c"), tool("d")], settings);

    let (events, result) = run(&agent, "Go.", RunOptions::default());
    let mut started = Vec::new();
    let mut results: Vec<ToolResult> = Vec::new();
    for event in events {
        match event {
            AgentEvent::RunStarted { run_id, .. } => started.push(run_id),
            AgentEvent::ToolResult { result } => results.push(result),
            _ => {}
        }
    }

    assert_eq!(tool_names(&model.requests()), [["a", "b", "c"], ["a", "b", "c"]]);
    assert_eq!(
        serde_json::to_value(&results[0]).expect("JSON"),
        json!({
            "callId": "c1", "name": "d", "kind": "error",
            "output": { "code": "tool_not_offered", "message": "Tool not offered at this step: d" },
        })
    );
    assert_eq!(*executed.lock().expect("unpoisoned"), ["b"]);
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("the answer")));
    let all = || vec!["a".to_owned(), "b".to_owned(), "c".to_owned(), "d".to_owned()];
    assert_eq!(
        *seen.lock().expect("unpoisoned"),
        [(started[0].clone(), 1, false, all()), (started[0].clone(), 2, false, all())]
    );
}
