// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/interrupt-resume.test.ts
//!
//! Interrupt and resume. The state goes through a JSON round trip, as a caller would store it.

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, ApprovalAnswer, Approvals, Budget, Effect, IdGen, RunHandle, RunOptions, RunResult,
    SerializedRunState, StopReason, ToolOutput, define_agent,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, fixed_clock, text, tool, tool_turn};

/// Ids `<prefix>1`, `<prefix>2`, … in order.
struct Prefixed(&'static str, AtomicU64);

impl IdGen for Prefixed {
    fn next_id(&self) -> String {
        format!("{}{}", self.0, self.1.fetch_add(1, Ordering::SeqCst) + 1)
    }
}

/// The approval call comes first, so the result of `look` waits in the state for its turn.
fn script() -> Vec<Vec<lugos_core::ModelStreamPart>> {
    vec![tool_turn(&[("c1", "send", r#"{"to":"ops"}"#), ("c2", "look", "{}")]), text(&["Sent."])]
}

struct Setup {
    agent: lugos_core::Agent,
    model: Arc<ScriptedModel>,
    executed: Arc<Mutex<Vec<String>>>,
}

/// A fresh agent whose `send` tool needs approval unless `approved`, with its own records.
fn setup(turns: Vec<Vec<lugos_core::ModelStreamPart>>, approved: bool) -> Setup {
    let executed = Arc::new(Mutex::new(Vec::new()));
    let make = |name: &'static str, needs_approval: bool| {
        let seen = Arc::clone(&executed);
        let mut each = tool(name, move |_, _| {
            seen.lock().expect("unpoisoned").push(name.to_owned());
            futures::future::ready(Ok(ToolOutput::Value(json!(format!("{name} done"))))).boxed()
        });
        each.effect = if name == "send" { Effect::External } else { Effect::Read };
        each.needs_approval = needs_approval;
        each.arc()
    };
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = lugos_core::AgentOptions::default();
    options.name = "mailer".to_owned();
    options.tools = vec![make("send", !approved), make("look", false)];
    options.clock = Some(Arc::new(fixed_clock(0, 1)));
    let prefix = if approved { "base-" } else { "run-" };
    options.ids = Some(Arc::new(Prefixed(prefix, AtomicU64::new(0))));
    let agent = define_agent(model.clone(), Budget::new(3), options).expect("a valid agent");
    Setup { agent, model, executed }
}

fn drive(mut run: RunHandle) -> (Vec<AgentEvent>, RunResult) {
    let events = block_on((&mut run).collect::<Vec<_>>());
    (events, block_on(run.result()))
}

fn interrupted() -> (Setup, Vec<AgentEvent>, RunResult) {
    let first = setup(script(), false);
    let run = first.agent.run("Mail ops.", RunOptions::default()).expect("the run starts");
    let (events, result) = drive(run);
    (first, events, result)
}

/// Replaces each distinct id by the rank of its first appearance.
fn normalise(events: &[AgentEvent]) -> Value {
    fn walk(value: &mut Value, ranks: &mut HashMap<String, usize>) {
        match value {
            Value::Object(map) => {
                for (key, field) in map.iter_mut() {
                    let is_id =
                        ["runId", "messageId", "requestId", "callId"].contains(&key.as_str());
                    match field {
                        Value::String(id) if is_id => {
                            let next = ranks.len();
                            *field = json!(*ranks.entry(id.clone()).or_insert(next));
                        }
                        _ => walk(field, ranks),
                    }
                }
            }
            Value::Array(items) => items.iter_mut().for_each(|item| walk(item, ranks)),
            _ => {}
        }
    }
    let mut value = json!(events);
    walk(&mut value, &mut HashMap::new());
    value
}

fn from_result_of(call_id: &str, events: &[AgentEvent]) -> Vec<AgentEvent> {
    let at = events
        .iter()
        .position(
            |event| matches!(event, AgentEvent::ToolResult { result } if result.call_id == call_id),
        )
        .expect("a result of the call");
    events[at..].to_vec()
}

fn resume(answer: ApprovalAnswer) -> (Setup, Vec<AgentEvent>, RunResult) {
    let (_, events, _) = interrupted();
    let Some(AgentEvent::Interrupt { request, state }) =
        events.iter().find(|event| matches!(event, AgentEvent::Interrupt { .. }))
    else {
        panic!("the run was interrupted");
    };
    let state: SerializedRunState =
        serde_json::from_value(json!(state)).expect("a state round-trips");
    let second = setup(script()[1..].to_vec(), false);
    let approvals: Approvals = [(request.request_id.clone(), answer)].into();
    let run =
        second.agent.resume(&state, approvals, RunOptions::default()).expect("the run resumes");
    let (events, result) = drive(run);
    (second, events, result)
}

fn approved() -> ApprovalAnswer {
    ApprovalAnswer::Approved { input: None, content: None }
}

/// FR-I1: given a tool with needsApproval: true, called in a batch with a tool that needs no
/// approval, when the model calls both, then the other tool runs; the run emits interrupt {
/// request, state } and ends with interrupted; the approval tool does not run
#[test]
fn interrupt_on_approval() {
    let (first, events, result) = interrupted();
    assert_eq!(*first.executed.lock().expect("unpoisoned"), ["look"]);
    let interrupts: Vec<&AgentEvent> =
        events.iter().filter(|event| matches!(event, AgentEvent::Interrupt { .. })).collect();
    assert_eq!(interrupts.len(), 1);
    let interrupt = json!(interrupts[0]);
    assert_eq!(
        interrupt["request"]["call"],
        json!({ "callId": "c1", "name": "send", "input": r#"{"to":"ops"}"# })
    );
    let state = &interrupt["state"];
    assert_eq!(state["version"], 1);
    assert_eq!(state["runId"], "run-1");
    assert_eq!(state["step"], 1);
    assert_eq!(state["usage"], json!({ "inputTokens": 10, "outputTokens": 5 }));
    assert_eq!(state["pendingToolCalls"][0]["callId"], "c1");
    assert_eq!(state["pendingToolCalls"][0]["name"], "send");
    assert_eq!(state["pendingToolCalls"].as_array().map(Vec::len), Some(1));
    assert_eq!(
        state["toolResults"],
        json!([{ "callId": "c2", "name": "look", "kind": "value", "output": "look done" }])
    );
    assert_eq!(&events[events.len() - 2], interrupts[0]);
    assert_eq!(
        events.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::Interrupted, output: None })
    );
    assert_eq!(json!(result.state), interrupt["state"]);
    assert_eq!(first.model.sent().len(), 1);
}

/// FR-I2: given the state is serialized to JSON, then resume runs with approved on a new agent
/// instance, when the run resumes, then run.started has the original runId. From the approved tool
/// call tool.result onward, the events equal those of a run approved without interruption (ids
/// compared after normalisation)
#[test]
fn resume_approved() {
    let (second, events, result) = resume(approved());
    assert_eq!(
        json!(events[0]),
        json!({ "type": "run.started", "runId": "run-1", "agent": "mailer", "model": "test:scripted" })
    );
    assert_eq!(*second.executed.lock().expect("unpoisoned"), ["send"]);

    let baseline = setup(script(), true);
    let run = baseline.agent.run("Mail ops.", RunOptions::default()).expect("the run starts");
    let (straight, _) = drive(run);
    assert_eq!(
        normalise(&from_result_of("c1", &events)),
        normalise(&from_result_of("c1", &straight))
    );
    let messages = |requests: &[lugos_core::ModelRequest]| {
        json!(requests.iter().map(|r| &r.messages).collect::<Vec<_>>())
    };
    assert_eq!(messages(&second.model.sent()), messages(&baseline.model.sent()[1..]));
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("Sent.")));
}

/// FR-I3: given the same resume with denied, when the run resumes, then a denied result goes back
/// to the model
#[test]
fn resume_denied() {
    let (second, _, result) = resume(ApprovalAnswer::Denied { reason: None, action: None });
    assert!(second.executed.lock().expect("unpoisoned").is_empty());
    let sent = second.model.sent();
    let last = json!(sent[0].messages.last());
    assert_eq!(last["role"], "tool");
    let content = &last["content"];
    assert_eq!(content[0]["callId"], "c1");
    assert_eq!(content[0]["name"], "send");
    assert_eq!(content[0]["kind"], "denied");
    assert_eq!(
        content[0]["output"],
        json!({ "code": "denied", "message": "The approver denied this call." })
    );
    assert_eq!(content[1]["callId"], "c2");
    assert_eq!(content[1]["name"], "look");
    assert_eq!(content[1]["kind"], "value");
    assert_eq!(content[1]["output"], "look done");
    assert_eq!(result.stop_reason, Some(StopReason::End));
}
