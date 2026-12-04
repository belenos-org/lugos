// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/middleware.test.ts
//!
//! Middleware decisions.

mod support;

use futures::executor::block_on;
use futures::future;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Agent, AgentEvent, Budget, Decision, HookName, Middleware, ModelPort, RunOptions, StopReason,
    ToolOutput, Usage, define_agent,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, settings, text, text_turn, tool, tool_turn};

/// An agent over `model` with the `write` tools `send` and `look`, and the names they executed.
fn agent(
    model: Arc<dyn ModelPort>,
    middleware: Vec<Middleware>,
    max_steps: u64,
) -> (Agent, Arc<Mutex<Vec<String>>>) {
    let executed = Arc::new(Mutex::new(Vec::new()));
    let make = |name: &'static str| {
        let executed = Arc::clone(&executed);
        let mut made = tool::<(), _>(name, move |_, _| {
            executed.lock().expect("unpoisoned").push(name.to_owned());
            future::ready(Ok(ToolOutput::Value(json!("done")))).boxed()
        });
        made.effect = lugos_core::Effect::Write;
        made.arc()
    };
    let mut options = settings::<()>("a");
    options.tools = vec![make("send"), make("look")];
    options.middleware = middleware;
    let agent = define_agent(model, Budget::new(max_steps), options).expect("a valid agent");
    (agent, executed)
}

fn decide(decision: Decision) -> lugos_core::Decided {
    future::ready(Ok(decision)).boxed()
}

fn usage(input: u64, output: u64) -> Usage {
    Usage { input_tokens: input, output_tokens: output, ..Usage::default() }
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-M1: given beforeModel returns deny, when a step starts, then a decision event is emitted,
/// the run ends with denied, and the model is not called
#[test]
fn before_model_deny() {
    let model = Arc::new(ScriptedModel::new(vec![text(&["never"])]));
    let mut deny = Middleware::default();
    deny.before_model = Some(Arc::new(|_| decide(Decision::Deny { reason: "closed".to_owned() })));
    let (agent, _) = agent(model.clone(), vec![deny], 3);
    let events: Vec<AgentEvent> =
        block_on(agent.run("Go", RunOptions::default()).expect("the run starts").collect());
    let decisions: Vec<&AgentEvent> =
        events.iter().filter(|event| matches!(event, AgentEvent::Decision { .. })).collect();
    assert_eq!(
        decisions,
        [&AgentEvent::Decision {
            hook: HookName::BeforeModel,
            decision: Decision::Deny { reason: "closed".to_owned() },
        }]
    );
    assert_eq!(
        events.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::Denied, output: None })
    );
    assert_eq!(model.sent().len(), 0);
}

/// FR-M2: given beforeTool returns deny or guide, when a tool call arrives, then the tool does not
/// run; a denied result or the feedback goes back to the model; the run continues
#[test]
fn before_tool_deny_and_guide() {
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[("c1", "send", "{}"), ("c2", "look", "{}")]),
        text(&["ok"]),
    ]));
    let mut gate = Middleware::default();
    gate.before_tool = Some(Arc::new(|_, call| {
        decide(if call.name == "send" {
            Decision::Deny { reason: "sending is off".to_owned() }
        } else {
            Decision::Guide { feedback: "read the cache instead".to_owned() }
        })
    }));
    let (guarded, executed) = agent(model.clone(), vec![gate], 3);
    let mut run = guarded.run("Go", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    assert!(executed.lock().expect("unpoisoned").is_empty());
    assert_eq!(
        json!(model.sent()[1].messages.last()),
        json!({
            "role": "tool",
            "content": [
                {
                    "type": "tool-result",
                    "callId": "c1",
                    "name": "send",
                    "kind": "denied",
                    "output": { "code": "denied", "message": "sending is off" },
                },
                {
                    "type": "tool-result",
                    "callId": "c2",
                    "name": "look",
                    "kind": "value",
                    "output": "read the cache instead",
                },
            ],
        })
    );
    let hooks: Vec<HookName> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Decision { hook, .. } => Some(*hook),
            _ => None,
        })
        .collect();
    assert_eq!(hooks, [HookName::BeforeTool, HookName::BeforeTool]);
    let result = block_on(run.result());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("ok")));

    // The events and the result are the code fixture's (FR-LANG21).
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": result }));
    assert_eq!(lines, fixture("middleware/before-tool-deny-and-guide.jsonl"));
}

/// FR-M3: given afterModel returns guide, when a reply arrives, then the reply is discarded but
/// charged, the feedback is added, and a new step starts (it counts towards maxSteps)
#[test]
fn after_model_guide() {
    let script = || {
        Arc::new(ScriptedModel::new(vec![
            text_turn(&["long answer"], 10, 5),
            text_turn(&["short"], 20, 2),
        ]))
    };
    let brief = || {
        let replies = Arc::new(AtomicUsize::new(0));
        let mut brief = Middleware::default();
        brief.after_model = Some(Arc::new(move |_, _| {
            decide(if replies.fetch_add(1, Ordering::SeqCst) == 0 {
                Decision::Guide { feedback: "Be brief.".to_owned() }
            } else {
                Decision::Proceed
            })
        }));
        brief
    };
    let model = script();
    let (guided, _) = agent(model.clone(), vec![brief()], 3);
    let mut run = guided.run("Go", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    assert_eq!(
        json!(model.sent()[1].messages),
        json!([
            { "role": "user", "content": [{ "type": "text", "text": "Go" }] },
            { "role": "user", "content": [{ "type": "text", "text": "Be brief." }] },
        ])
    );
    let steps = events.iter().filter(|event| matches!(event, AgentEvent::StepStarted { .. }));
    assert_eq!(steps.count(), 2);
    let result = block_on(run.result());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("short")));
    assert_eq!(result.usage, usage(30, 7));

    let (limited, _) = agent(script(), vec![brief()], 1);
    let limited =
        block_on(limited.run("Go", RunOptions::default()).expect("the run starts").result());
    assert_eq!(limited.stop_reason, Some(StopReason::MaxSteps));
    assert_eq!(limited.usage, usage(10, 5));
}

/// FR-M4: given two middleware and the first returns deny, when a hook runs, then the second is
/// not called
#[test]
fn first_deny_short_circuits() {
    let consulted = Arc::new(Mutex::new(Vec::new()));
    let mut first = Middleware::default();
    first.before_model = Some(Arc::new(|_| decide(Decision::Deny { reason: "no".to_owned() })));
    let mut second = Middleware::default();
    let seen = Arc::clone(&consulted);
    second.before_model = Some(Arc::new(move |_| {
        seen.lock().expect("unpoisoned").push("second");
        decide(Decision::Proceed)
    }));
    let model = Arc::new(ScriptedModel::new(vec![text(&["x"])]));
    let (agent, _) = agent(model, vec![first, second], 3);
    let result = block_on(agent.run("Go", RunOptions::default()).expect("the run starts").result());
    assert_eq!(result.stop_reason, Some(StopReason::Denied));
    assert!(consulted.lock().expect("unpoisoned").is_empty());
}
