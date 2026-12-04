// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/abort-hooks.test.ts
//!
//! An abort during a hook or an output check (regression lugos-yfo). Each hook fires the signal
//! when it is entered, then never settles: the run ends with `aborted` at once, or the test hangs.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AgentEvent, BoxError, Budget, Decision, Middleware, OutputSchema, RunOptions,
    StopReason, define_agent,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{ScriptedModel, object, returning, settings, text, tool_turn};

const ABORTED: AgentEvent =
    AgentEvent::RunFinished { stop_reason: StopReason::Aborted, output: None };

/// A hook body that fires `controller` once entered, then never settles.
fn hang<T: Send + 'static>(
    controller: &AbortController,
) -> BoxFuture<'static, Result<T, BoxError>> {
    controller.abort();
    future::pending().boxed()
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// given a ${name} hook that never settles, when the signal fires, then the run ends with aborted
/// at once
#[test]
fn a_hook_that_never_settles() {
    for name in ["beforeModel", "afterModel", "beforeTool", "afterTool"] {
        let controller = Arc::new(AbortController::new());
        let mut middleware = Middleware::default();
        let c = Arc::clone(&controller);
        match name {
            "beforeModel" => {
                middleware.before_model = Some(Arc::new(move |_| hang::<Decision>(&c)))
            }
            "afterModel" => {
                middleware.after_model = Some(Arc::new(move |_, _| hang::<Decision>(&c)));
            }
            "beforeTool" => {
                middleware.before_tool = Some(Arc::new(move |_, _| hang::<Decision>(&c)));
            }
            _ => middleware.after_tool = Some(Arc::new(move |_, _, _| hang::<Decision>(&c))),
        }
        let model = Arc::new(ScriptedModel::new(vec![
            tool_turn(&[("c1", "lookup", "{}")]),
            text(&["done"]),
        ]));
        let mut lookup = returning::<()>("lookup", json!("found"));
        lookup.spec.description = "Looks something up.".to_owned();
        let mut options = settings::<()>("hooked");
        options.tools = vec![lookup.arc()];
        options.middleware = vec![middleware];
        let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
        let mut run_options = RunOptions::default();
        run_options.signal = Some(controller.signal());
        let mut run = agent.run("go", run_options).expect("the run starts");
        let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
        assert!(events.contains(&ABORTED), "{name}: {events:?}");

        if name == "beforeTool" {
            // The events and the result are the code fixture's (FR-LANG21).
            let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
            lines.push(json!({ "result": block_on(run.result()) }));
            assert_eq!(lines, fixture("abort-hooks/before-tool-hangs.jsonl"));
        }
    }
}

/// given an output validator that never settles, when the signal fires, then the run ends with
/// aborted at once
#[test]
fn an_output_check_that_never_settles() {
    let controller = Arc::new(AbortController::new());
    let c = Arc::clone(&controller);
    let mut output = OutputSchema::new(object(json!({ "type": "object" })), Ok);
    output.check = Arc::new(move |_| hang(&c));
    let model = Arc::new(ScriptedModel::new(vec![text(&["{\"ok\":true}"])]));
    let mut options = settings::<()>("structured");
    options.output = Some(output);
    let agent = define_agent(model, Budget::new(1), options).expect("a valid agent");
    let mut run_options = RunOptions::default();
    run_options.signal = Some(controller.signal());
    let events: Vec<AgentEvent> =
        block_on(agent.run("go", run_options).expect("the run starts").collect());
    assert!(events.contains(&ABORTED), "{events:?}");
}
