// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/answers-and-tool-errors.test.ts
//!
//! Answer-form approvals and coded tool errors (ADR 0004, sections 1, 2 and 4). A tool that fails
//! returns an `Err`, whose name in the result is the host's (`Error`, where the reference's test
//! throws a `TypeError`: divergence D-1).

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, ApprovalAnswer, Approvals, BoxError, Budget, Decision, Effect, Message, Middleware,
    ModelStreamPart, RunHandle, RunOptions, RunResult, SerializedRunState, StopReason, ToolError,
    ToolErrorCode, ToolOutput, ToolResult, define_agent,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, object, settings, text, tool, tool_turn};

fn drive(mut run: RunHandle) -> (Vec<AgentEvent>, RunResult) {
    let events = block_on((&mut run).collect::<Vec<_>>());
    (events, block_on(run.result()))
}

fn results(events: &[AgentEvent]) -> Vec<ToolResult> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect()
}

struct Mailer {
    agent: lugos_core::Agent,
    model: Arc<ScriptedModel>,
    executed: Arc<Mutex<Vec<Value>>>,
}

/// An agent whose `send` tool needs approval and accepts only a string `to`.
fn mailer(turns: Vec<Vec<ModelStreamPart>>) -> Mailer {
    let executed = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&executed);
    let mut send = tool::<(), _>("send", move |input: Value, _| {
        seen.lock().expect("unpoisoned").push(input.clone());
        let to = input["to"].as_str().unwrap_or_default().to_owned();
        futures::future::ready(Ok(ToolOutput::Value(json!(format!("sent to {to}"))))).boxed()
    });
    send.spec.description = "Sends a mail.".to_owned();
    send.spec.input_schema =
        object(json!({ "type": "object", "properties": { "to": { "type": "string" } } }));
    send.effect = Effect::External;
    send.needs_approval = true;
    send.validate = Some(Box::new(|value: Value| match value["to"].as_str() {
        Some(to) => Ok(json!({ "to": to })),
        None => Err(vec!["to must be a string".to_owned()]),
    }));
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = settings("mailer");
    options.tools = vec![send.arc()];
    let agent = define_agent(model.clone(), Budget::new(3), options).expect("a valid agent");
    Mailer { agent, model, executed }
}

struct Answered {
    executed: Vec<Value>,
    events: Vec<AgentEvent>,
    sent: Vec<Message>,
    result: RunResult,
}

/// Interrupts a run on `send`, then resumes it on a new agent with `answer`.
fn answered(answer: ApprovalAnswer) -> Answered {
    let first = mailer(vec![tool_turn(&[("c1", "send", r#"{"to":"ops"}"#)])]);
    let paused = block_on(
        first.agent.run("Mail ops.", RunOptions::default()).expect("the run starts").result(),
    );
    let state: SerializedRunState =
        serde_json::from_value(json!(paused.state.expect("interrupted"))).expect("round-trips");
    let request = state.approvals[0].request_id.clone();
    let second = mailer(vec![text(&["Done."])]);
    let approvals: Approvals = [(request, answer)].into();
    let (events, result) =
        drive(second.agent.resume(&state, approvals, RunOptions::default()).expect("resumes"));
    let sent =
        second.model.sent().first().map(|request| request.messages.to_vec()).unwrap_or_default();
    let executed = second.executed.lock().expect("unpoisoned").clone();
    Answered { executed, events, sent, result }
}

fn result_json(value: Value) -> ToolResult {
    serde_json::from_value(value).expect("a tool result")
}

/// FR-I4: given an approved answer with an edited input, valid then invalid, when the run resumes,
/// then the tool runs with the edited input and the model receives { editedInput, output }; an
/// invalid edit gives an error result with code input_invalid
#[test]
fn approved_with_an_edited_input() {
    let valid =
        answered(ApprovalAnswer::Approved { input: Some(json!({ "to": "sales" })), content: None });
    assert_eq!(valid.executed, [json!({ "to": "sales" })]);
    let edited = json!({
        "callId": "c1", "name": "send", "kind": "value",
        "output": { "editedInput": { "to": "sales" }, "output": "sent to sales" }
    });
    assert_eq!(results(&valid.events), [result_json(edited.clone())]);
    let mut part = edited.clone();
    part["type"] = json!("tool-result");
    assert_eq!(json!(valid.sent.last()), json!({ "role": "tool", "content": [part] }));
    // The model's original tool call stays in the transcript unchanged.
    assert_eq!(
        json!(valid.sent[valid.sent.len() - 2]),
        json!({ "role": "assistant", "content": [
            { "type": "tool-call", "callId": "c1", "name": "send", "input": r#"{"to":"ops"}"# }
        ] })
    );
    assert_eq!(valid.result.stop_reason, Some(StopReason::End));

    let invalid =
        answered(ApprovalAnswer::Approved { input: Some(json!({ "to": 42 })), content: None });
    assert!(invalid.executed.is_empty());
    assert_eq!(
        results(&invalid.events),
        [result_json(json!({
            "callId": "c1", "name": "send", "kind": "error",
            "output": { "code": "input_invalid", "message": "Invalid input: to must be a string" }
        }))]
    );
    assert_eq!(invalid.result.stop_reason, Some(StopReason::End));
}

/// FR-I5: given a denied answer with a reason, when the run resumes, then the tool result sent to
/// the model contains that reason
#[test]
fn denied_with_a_reason() {
    let denied = answered(ApprovalAnswer::Denied {
        reason: Some("Ops is on holiday.".to_owned()),
        action: None,
    });
    assert!(denied.executed.is_empty());
    let result = json!({
        "callId": "c1", "name": "send", "kind": "denied",
        "output": { "code": "denied", "message": "Ops is on holiday." }
    });
    let mut part = result.clone();
    part["type"] = json!("tool-result");
    assert_eq!(json!(denied.sent.last()), json!({ "role": "tool", "content": [part] }));

    let unexplained = answered(ApprovalAnswer::Denied { reason: None, action: None });
    let mut expected = result;
    expected["output"] = json!({ "code": "denied", "message": "The approver denied this call." });
    assert_eq!(results(&unexplained.events), [result_json(expected)]);
}

/// FR-I6: given a tool that throws, a tool that returns toolError(tool_timeout, …), an unknown
/// tool name and a denied call, when their results go back to the model, then each output is {
/// code, message } with tool_failed, tool_timeout, unknown_tool and denied respectively
#[test]
fn coded_tool_errors() {
    let base = |name: &str, execute: fn() -> Result<ToolOutput, BoxError>| {
        let mut each = tool::<(), _>(name, move |_, _| futures::future::ready(execute()).boxed());
        each.spec.description = "A tool.".to_owned();
        each.arc()
    };
    let failing = base("failing", || Err("disk full".into()));
    let slow = base("slow", || {
        Ok(ToolOutput::Error(ToolError::new(ToolErrorCode::ToolTimeout, "too slow")))
    });
    let guarded = base("guarded", || Ok(ToolOutput::Value(json!("never"))));
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[
            ("c1", "failing", "{}"),
            ("c2", "slow", "{}"),
            ("c3", "missing", "{}"),
            ("c4", "guarded", "{}"),
        ]),
        text(&["Sorry."]),
    ]));
    let mut middleware = Middleware::default();
    middleware.before_tool = Some(Arc::new(|_, call| {
        let decision = if call.name == "guarded" {
            Decision::Deny { reason: "not today".to_owned() }
        } else {
            Decision::Proceed
        };
        futures::future::ready(Ok(decision)).boxed()
    }));
    let mut options = settings("a");
    options.tools = vec![failing, slow, guarded];
    options.middleware = vec![middleware];
    let agent = define_agent(model.clone(), Budget::new(2), options).expect("a valid agent");

    let (events, result) = drive(agent.run("Try", RunOptions::default()).expect("the run starts"));

    let coded = |code: &str, message: &str| json!({ "code": code, "message": message });
    let expected = json!([
        { "callId": "c1", "name": "failing", "kind": "error", "output": coded("tool_failed", "Error: disk full") },
        { "callId": "c2", "name": "slow", "kind": "error", "output": coded("tool_timeout", "too slow") },
        { "callId": "c3", "name": "missing", "kind": "error", "output": coded("unknown_tool", "Unknown tool: missing") },
        { "callId": "c4", "name": "guarded", "kind": "denied", "output": coded("denied", "not today") },
    ]);
    assert_eq!(json!(results(&events)), expected);
    let parts: Vec<Value> = expected
        .as_array()
        .expect("an array")
        .iter()
        .map(|result| {
            let mut part = result.clone();
            part["type"] = json!("tool-result");
            part
        })
        .collect();
    assert_eq!(json!(model.sent()[1].messages.last()), json!({ "role": "tool", "content": parts }));
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("Sorry.")));
}
