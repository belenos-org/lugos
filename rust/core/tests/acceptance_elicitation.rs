// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/elicitation.test.ts
//!
//! Elicitation (ADR 0007, section 4): a tool that asks the user, answered through a resume.

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, ApprovalAnswer, Approvals, Budget, Decision, DenialAction, Effect, Elicitation,
    ErrorCode, Middleware, ModelStreamPart, RunHandle, RunOptions, RunResult, SerializedRunState,
    StopReason, ToolOutput, ToolResult, define_agent,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, object, settings, text, tool, tool_turn};

fn drive(mut run: RunHandle) -> (Vec<AgentEvent>, RunResult) {
    let events = block_on((&mut run).collect::<Vec<_>>());
    (events, block_on(run.result()))
}

fn requested_schema() -> Value {
    json!({ "type": "object", "properties": { "name": { "type": "string" } } })
}

struct Setup {
    agent: lugos_core::Agent,
    model: Arc<ScriptedModel>,
    answers: Arc<Mutex<Vec<Option<Value>>>>,
    ran: Arc<Mutex<Vec<String>>>,
}

/// An agent with an `ask` tool that elicits, a `publish` tool that needs approval and `look`.
fn setup(turns: Vec<Vec<ModelStreamPart>>, middleware: Vec<Middleware>) -> Setup {
    let answers = Arc::new(Mutex::new(Vec::new()));
    let ran = Arc::new(Mutex::new(Vec::new()));
    let (seen, log) = (Arc::clone(&answers), Arc::clone(&ran));
    let mut ask = tool::<(), _>("ask", move |_, ctx| {
        log.lock().expect("unpoisoned").push("ask".to_owned());
        seen.lock().expect("unpoisoned").push(ctx.answer.clone());
        let content = ctx.answer.clone().unwrap_or(Value::Null);
        futures::future::ready(Ok(ToolOutput::Value(
            json!({ "action": "accept", "content": content }),
        )))
        .boxed()
    });
    ask.spec.description = "Asks the user.".to_owned();
    ask.spec.input_schema =
        object(json!({ "type": "object", "properties": { "question": { "type": "string" } } }));
    ask.validate = Some(Box::new(|value: Value| match value["question"].as_str() {
        Some(question) => Ok(json!({ "question": question.trim() })),
        None => Err(vec!["question must be a string".to_owned()]),
    }));
    ask.elicitation = Some(Box::new(|input: &Value| Elicitation {
        message: input["question"].as_str().unwrap_or_default().to_owned(),
        requested_schema: object(requested_schema()),
    }));
    let plain = |name: &'static str, needs_approval: bool| {
        let (seen, log) = (Arc::clone(&answers), Arc::clone(&ran));
        let mut each = tool::<(), _>(name, move |_, ctx| {
            log.lock().expect("unpoisoned").push(name.to_owned());
            seen.lock().expect("unpoisoned").push(ctx.answer.clone());
            futures::future::ready(Ok(ToolOutput::Value(json!(format!("{name} done"))))).boxed()
        });
        each.effect = if name == "publish" { Effect::External } else { Effect::Read };
        each.needs_approval = needs_approval;
        each.arc()
    };
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = settings("asker");
    options.tools = vec![ask.arc(), plain("publish", true), plain("look", false)];
    options.middleware = middleware;
    let agent = define_agent(model.clone(), Budget::new(3), options).expect("a valid agent");
    Setup { agent, model, answers, ran }
}

fn ask_turn() -> Vec<ModelStreamPart> {
    tool_turn(&[("c1", "ask", r#"{"question":"  Whose birthday? "}"#)])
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

fn round_trip(state: SerializedRunState) -> SerializedRunState {
    serde_json::from_value(json!(state)).expect("a state round-trips")
}

/// The interrupted state of a run whose model calls `ask`, after a JSON round trip.
fn asked_state() -> SerializedRunState {
    let run = setup(vec![ask_turn()], vec![]);
    let result = block_on(
        run.agent.run("Plan the party.", RunOptions::default()).expect("the run starts").result(),
    );
    assert_eq!(result.stop_reason, Some(StopReason::Interrupted));
    round_trip(result.state.expect("an interrupted run carries its state"))
}

/// FR-ASK1: given a tool with elicitation and no needsApproval called with a valid input, and the
/// same call denied by beforeTool, when they run, then the first ends interrupted with one request
/// whose elicitation is the tool's for the validated input, with the tool call and its effect,
/// without running execute; the second never interrupts and the model receives the denied result
#[test]
fn elicitation_interrupts() {
    let first = setup(vec![ask_turn()], vec![]);
    let (events, result) =
        drive(first.agent.run("Plan the party.", RunOptions::default()).expect("the run starts"));
    assert_eq!(result.stop_reason, Some(StopReason::Interrupted));
    let approvals = json!(result.state.as_ref().expect("a state").approvals);
    assert_eq!(approvals.as_array().map(Vec::len), Some(1));
    let request = &approvals[0];
    assert!(request["requestId"].is_string());
    assert!(request["reason"].is_string());
    let mut rest = request.clone();
    let fields = rest.as_object_mut().expect("an object");
    fields.remove("requestId");
    fields.remove("reason");
    assert_eq!(
        rest,
        json!({
            "call": { "callId": "c1", "name": "ask", "input": r#"{"question":"  Whose birthday? "}"# },
            "effect": "read",
            "elicitation": { "message": "Whose birthday?", "requestedSchema": requested_schema() },
        })
    );
    assert!(first.ran.lock().expect("unpoisoned").is_empty());
    // Its events and result are the code fixture's (FR-LANG21).
    let fixture = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/events/elicitation/interrupted-on-ask.jsonl"
    ))
    .expect("the fixture is readable");
    let expected: Vec<Value> =
        fixture.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect();
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": result }));
    assert_eq!(lines, expected);

    let mut deny = Middleware::default();
    deny.before_tool = Some(Arc::new(|_, _| {
        futures::future::ready(Ok(Decision::Deny { reason: "No questions.".to_owned() })).boxed()
    }));
    let denied = setup(vec![ask_turn(), text(&["Fine."])], vec![deny]);
    let (events, _) =
        drive(denied.agent.run("Plan the party.", RunOptions::default()).expect("the run starts"));
    assert!(!events.iter().any(|event| matches!(event, AgentEvent::Interrupt { .. })));
    assert_eq!(
        json!(results(&events)),
        json!([{
            "callId": "c1", "name": "ask", "kind": "denied",
            "output": { "code": "denied", "message": "No questions." }
        }])
    );
    let sent = json!(denied.model.sent()[1].messages.last()).to_string();
    assert!(sent.contains("No questions."));
    assert!(denied.ran.lock().expect("unpoisoned").is_empty());
}

/// FR-ASK2: given the interrupted elicitation, a run interrupted by a tool approval and a tool
/// without elicitation whose input holds an answer key, when they resume with content, input, no
/// content, decline, or content and cancel on the approval, and the last tool is called, then
/// content reaches ctx.answer once and the tool value goes to the model, the misfit answers throw
/// LugosConfigError, the decline gives a denied result without running the tool, and the last tool
/// sees no answer
#[test]
fn elicitation_answers() {
    let state = asked_state();
    let request_id = state.approvals[0].request_id.clone();
    let resume_with = |answer: ApprovalAnswer| {
        let run = setup(vec![ask_turn(), text(&["Thanks."])], vec![]);
        let approvals: Approvals = [(request_id.clone(), answer)].into();
        let handle = run.agent.resume(&state, approvals, RunOptions::default());
        (run, handle)
    };

    let content = json!({ "name": "Ada" });
    let (accepted, handle) =
        resume_with(ApprovalAnswer::Approved { input: None, content: Some(content.clone()) });
    let (events, _) = drive(handle.expect("the run resumes"));
    assert_eq!(*accepted.ran.lock().expect("unpoisoned"), ["ask"]);
    assert_eq!(*accepted.answers.lock().expect("unpoisoned"), [Some(content.clone())]);
    assert_eq!(
        json!(results(&events)),
        json!([{ "callId": "c1", "name": "ask", "kind": "value", "output": { "action": "accept", "content": content } }])
    );
    assert!(json!(accepted.model.sent()[0].messages.last()).to_string().contains("\"Ada\""));

    for answer in [
        ApprovalAnswer::Approved { input: Some(json!({ "question": "Other?" })), content: None },
        ApprovalAnswer::Approved { input: None, content: None },
    ] {
        let (misfit, handle) = resume_with(answer);
        let error = handle.err().expect("a misfit answer is refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
        assert!(misfit.ran.lock().expect("unpoisoned").is_empty());
    }

    let (declined, handle) =
        resume_with(ApprovalAnswer::Denied { reason: None, action: Some(DenialAction::Decline) });
    let (events, _) = drive(handle.expect("the run resumes"));
    let declined_results = results(&events);
    assert_eq!(declined_results.len(), 1);
    assert_eq!(json!(declined_results[0])["kind"], "denied");
    assert_eq!(json!(declined_results[0])["output"]["code"], "denied");
    assert!(declined.ran.lock().expect("unpoisoned").is_empty());

    let publishing = setup(vec![tool_turn(&[("p1", "publish", "{}")])], vec![]);
    let paused = block_on(
        publishing.agent.run("Publish.", RunOptions::default()).expect("the run starts").result(),
    );
    let saved = paused.state.expect("an interrupted run carries its state");
    let publish_id = saved.approvals[0].request_id.clone();
    for answer in [
        ApprovalAnswer::Approved { input: None, content: Some(content.clone()) },
        ApprovalAnswer::Denied { reason: None, action: Some(DenialAction::Cancel) },
    ] {
        let approvals: Approvals = [(publish_id.clone(), answer)].into();
        let error = publishing
            .agent
            .resume(&saved, approvals, RunOptions::default())
            .err()
            .expect("a misfit answer is refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
    }

    let looking = setup(
        vec![tool_turn(&[("l1", "look", r#"{"answer":{"name":"Mallory"}}"#)]), text(&["Seen."])],
        vec![],
    );
    block_on(looking.agent.run("Look.", RunOptions::default()).expect("the run starts").result());
    assert_eq!(*looking.ran.lock().expect("unpoisoned"), ["look"]);
    assert_eq!(*looking.answers.lock().expect("unpoisoned"), [None]);
}
