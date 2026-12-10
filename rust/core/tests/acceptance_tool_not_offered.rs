// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/tool-not-offered.test.ts
//!
//! A tool hidden at a step is refused (M13, ADR 0016, section 5): `tool_not_offered`, and the
//! offered names are not saved, so a recovery from a `reply` save point accepts every tool.

mod support;

use futures::executor::block_on;
use futures::future;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Agent, AgentEvent, Approvals, Budget, CheckpointPoint, Decision, Middleware, ModelStreamPart,
    RunOptions, Save, SerializedRunState, StopReason, ToolOutput, ToolResult, ToolResultKind,
    define_agent,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::save_port::save_port;
use support::{ScriptedModel, settings, text, tool, tool_turn};

type Executed = Arc<Mutex<Vec<String>>>;

fn results_of(events: &[AgentEvent]) -> Vec<ToolResult> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect()
}

fn only_a() -> Middleware {
    let mut middleware = Middleware::default();
    middleware.prepare_model = Some(Arc::new(|_, mut request| {
        request.tools.retain(|spec| spec.name == "a");
        future::ready(Ok(request)).boxed()
    }));
    middleware
}

fn deny_b() -> Middleware {
    let mut middleware = Middleware::default();
    middleware.before_tool = Some(Arc::new(|_, call| {
        let decision = if call.name == "b" {
            Decision::Deny { reason: "b is not for you".to_owned() }
        } else {
            Decision::Proceed
        };
        future::ready(Ok(decision)).boxed()
    }));
    middleware
}

fn build(
    turns: Vec<Vec<ModelStreamPart>>,
    middleware: Vec<Middleware>,
    executed: &Executed,
) -> Agent {
    let make = |name: &'static str| {
        let executed = Arc::clone(executed);
        tool::<(), _>(name, move |_, _| {
            executed.lock().expect("unpoisoned").push(name.to_owned());
            future::ready(Ok(ToolOutput::Value(json!(format!("{name} done"))))).boxed()
        })
        .arc()
    };
    let mut options = settings::<()>("selective");
    options.tools = vec![make("a"), make("b")];
    options.middleware = middleware;
    define_agent(Arc::new(ScriptedModel::new(turns)), Budget::new(4), options)
        .expect("a valid agent")
}

fn call_b(id: &str) -> Vec<ModelStreamPart> {
    tool_turn(&[(id, "b", "{}")])
}

fn not_offered(call_id: &str) -> ToolResult {
    ToolResult {
        call_id: call_id.to_owned(),
        name: "b".to_owned(),
        kind: ToolResultKind::Error,
        output: json!({ "code": "tool_not_offered", "message": "Tool not offered at this step: b" }),
        content: None,
    }
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// The state of a durable run's first `reply` save point.
fn reply_state(middleware: Vec<Middleware>, executed: &Executed) -> SerializedRunState {
    let port = Arc::new(save_port());
    let turns = vec![call_b("c1"), call_b("c2"), text(&["Done."])];
    let mut options = RunOptions::default();
    options.durable = Some(port.clone());
    let run = build(turns, middleware, executed).run("Go.", options).expect("the run starts");
    block_on(port.collect(run));
    port.saved()
        .into_iter()
        .find_map(|save| match save {
            Save::Checkpoint { point: CheckpointPoint::Reply, state } => Some(state),
            _ => None,
        })
        .expect("a reply checkpoint")
}

/// Recovers from that state; returns the recovered run's events and the tools it executed.
fn recover(middleware: impl Fn() -> Vec<Middleware>) -> (Vec<AgentEvent>, Vec<String>) {
    let executed: Executed = Arc::default();
    let state = reply_state(middleware(), &executed);
    executed.lock().expect("unpoisoned").clear();
    let port = Arc::new(save_port());
    let agent = build(vec![call_b("c2"), text(&["Done."])], middleware(), &executed);
    let mut options = RunOptions::default();
    options.durable = Some(port.clone());
    let run = agent.resume(&state, Approvals::new(), options).expect("the run resumes");
    let events = block_on(port.collect(run));
    let ran = executed.lock().expect("unpoisoned").clone();
    (events, ran)
}

/// FR-CTX8: given tools a and b, a hook that offers only a, and a model that calls b, then b again
/// at the next step, then answers; the same with a durable run killed after its first reply save
/// point and recovered; the same with no hook and a call to an absent tool c, when each runs, then
/// both calls to b get tool_not_offered, b's execute never runs and the run goes on to end; after
/// the recovery the first step's call to b is accepted and the next step's call is refused; a
/// beforeTool hook that denies b keeps it from running, recovery included; without a hook, c still
/// gets unknown_tool
#[test]
fn a_tool_not_offered_is_refused() {
    // A plain run: both calls are refused, and the run goes on.
    let executed: Executed = Arc::default();
    let plain =
        build(vec![call_b("c1"), call_b("c2"), text(&["Done."])], vec![only_a()], &executed);
    let mut run = plain.run("Go.", RunOptions::default()).expect("the run starts");
    let plain_events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    assert_eq!(results_of(&plain_events), [not_offered("c1"), not_offered("c2")]);
    assert!(executed.lock().expect("unpoisoned").is_empty());
    let result = block_on(run.result());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    // The plain run's events and result are the code fixture's (FR-LANG21).
    let mut lines: Vec<Value> = plain_events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": result }));
    assert_eq!(lines, fixture("tool-not-offered/offered-only-a.jsonl"));

    // A durable run recovered from its first reply save point.
    let (events, ran) = recover(|| vec![only_a()]);
    assert_eq!(
        results_of(&events),
        [
            ToolResult {
                call_id: "c1".to_owned(),
                name: "b".to_owned(),
                kind: ToolResultKind::Value,
                output: json!("b done"),
                content: None,
            },
            not_offered("c2"),
        ]
    );
    assert_eq!(ran, ["b"]);
    assert_eq!(
        events.last(),
        Some(&AgentEvent::RunFinished {
            stop_reason: StopReason::End,
            output: Some(json!("Done."))
        })
    );

    // With a beforeTool hook that denies b, b never runs, recovery included.
    let (events, ran) = recover(|| vec![only_a(), deny_b()]);
    assert!(ran.is_empty());
    let results = results_of(&events);
    assert_eq!(
        results[0],
        ToolResult {
            call_id: "c1".to_owned(),
            name: "b".to_owned(),
            kind: ToolResultKind::Denied,
            output: json!({ "code": "denied", "message": "b is not for you" }),
            content: None,
        }
    );
    assert_eq!(results[1], not_offered("c2"));

    // Without a hook, an absent tool is still unknown.
    let absent = build(vec![tool_turn(&[("c3", "c", "{}")]), text(&["Done."])], vec![], &executed);
    let absent_events: Vec<AgentEvent> =
        block_on(absent.run("Go.", RunOptions::default()).expect("the run starts").collect());
    assert_eq!(
        results_of(&absent_events),
        [ToolResult {
            call_id: "c3".to_owned(),
            name: "c".to_owned(),
            kind: ToolResultKind::Error,
            output: json!({ "code": "unknown_tool", "message": "Unknown tool: c" }),
            content: None,
        }]
    );
}
