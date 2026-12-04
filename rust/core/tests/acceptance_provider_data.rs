// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/provider-data.test.ts
//!
//! Provider data (ADR 0012, section 1): state a model returned that the next model call sends
//! back. The parts and messages are written in their JSON forms.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Agent, AgentEvent, ApprovalAnswer, Approvals, BoxError, Budget, Decision, Effect, Message,
    Middleware, ModelRequest, ModelStreamPart, RunOptions, Save, SerializedRunState, StopReason,
    ToolOutput, define_agent,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::save_port::{point, save_port};
use support::{ScriptedModel, settings, text, tool};

type Turns = Vec<Vec<ModelStreamPart>>;

fn provider_data() -> Value {
    json!({ "type": "provider-data", "source": "s/p:m", "data": { "sig": "x" } })
}

/// FR-PD1's script: provider data, text and a tool call, then a final text.
fn script() -> Turns {
    let first = serde_json::from_value(json!([
        provider_data(),
        { "type": "text-delta", "delta": "Looking." },
        { "type": "tool-call", "callId": "c1", "name": "lookup", "input": "{}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))
    .expect("parts");
    vec![first, text(&["Done."])]
}

fn expected_reply() -> Message {
    serde_json::from_value(json!({
        "role": "assistant",
        "content": [
            provider_data(),
            { "type": "text", "text": "Looking." },
            { "type": "tool-call", "callId": "c1", "name": "lookup", "input": "{}" },
        ],
    }))
    .expect("a message")
}

struct Setup {
    log: Arc<Mutex<Vec<String>>>,
    model: Arc<ScriptedModel>,
    agent: Agent,
}

/// An agent with `lookup` (needing approval when `approval`) and `send` (needing approval when
/// `send_approval`), each logging its name when it runs.
fn setup(turns: Turns, approval: bool, send_approval: bool, middleware: Vec<Middleware>) -> Setup {
    let log = Arc::new(Mutex::new(Vec::new()));
    let make = |name: &'static str, needs: bool| {
        let log = Arc::clone(&log);
        let mut made = tool(name, move |_, _| {
            log.lock().expect("unpoisoned").push(name.to_owned());
            future::ready(Ok(ToolOutput::Value(json!(format!("{name} done"))))).boxed()
        });
        made.effect = if name == "send" { Effect::External } else { Effect::Read };
        made.needs_approval = needs;
        made.arc()
    };
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = settings::<()>("reader");
    options.tools = vec![make("lookup", approval), make("send", send_approval)];
    options.middleware = middleware;
    let agent = define_agent(model.clone(), Budget::new(4), options).expect("a valid agent");
    Setup { log, model, agent }
}

/// Whether any event holds the provider data's part, `source` or `data`, even inside a string.
fn holds_provider_data(events: &[AgentEvent]) -> bool {
    let text = serde_json::to_string(events).expect("events have a JSON form");
    ["provider-data", "s/p:m", "sig"].iter().any(|mark| text.contains(mark))
}

fn assistant_of(request: Option<&ModelRequest>) -> Option<Message> {
    request?.messages.iter().find(|message| matches!(message, Message::Assistant { .. })).cloned()
}

fn approve_all(state: &SerializedRunState) -> Approvals {
    state
        .approvals
        .iter()
        .map(|request| {
            (request.request_id.clone(), ApprovalAnswer::Approved { input: None, content: None })
        })
        .collect()
}

/// The history of a saved state, with the provider data put first in its last assistant message.
fn with_provider_data(state: &SerializedRunState) -> SerializedRunState {
    let mut json = serde_json::to_value(state).expect("a state has a JSON form");
    let messages = json["messages"].as_array_mut().expect("messages");
    let last = messages.last_mut().expect("a last message");
    assert_eq!(last["role"], "assistant");
    last["content"].as_array_mut().expect("content").insert(0, provider_data());
    serde_json::from_value(json).expect("a state")
}

fn text_and_two_calls() -> Vec<ModelStreamPart> {
    serde_json::from_value(json!([
        { "type": "text-delta", "delta": "Both." },
        { "type": "tool-call", "callId": "c1", "name": "lookup", "input": "{}" },
        { "type": "tool-call", "callId": "c2", "name": "send", "input": "{}" },
        {
            "type": "finish",
            "finishReason": { "unified": "tool-calls" },
            "usage": { "inputTokens": 10, "outputTokens": 5 },
        },
    ]))
    .expect("parts")
}

/// FR-PD1: given a scripted model whose first reply is a provider-data part (source: s/p:m, data:
/// { sig: x }), text and a tool call, then a final text, when the agent runs, then the second
/// model call history holds the assistant message with the provider-data part first, then the
/// text, then the tool call, data deep-equal to what was streamed; no event carries it
#[test]
fn provider_data_goes_back_to_the_model() {
    let Setup { model, agent, .. } = setup(script(), false, true, vec![]);
    let run = agent.run("Look it up.", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.collect());
    assert_eq!(model.sent().len(), 2);
    assert_eq!(assistant_of(model.sent().get(1)), Some(expected_reply()));
    assert!(!holds_provider_data(&events));
    assert!(matches!(
        events.last(),
        Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. })
    ));
}

/// FR-PD2: given the run of FR-PD1 interrupted for approval after the first reply, serialized,
/// then resumed in a new agent, when the resumed run makes its next model call, then its history
/// holds the same provider-data part, unchanged
#[test]
fn provider_data_survives_a_resume() {
    let first = setup(script(), true, true, vec![]);
    let run = first.agent.run("Look it up.", RunOptions::default()).expect("the run starts");
    let interrupted = block_on(run.result());
    assert_eq!(interrupted.stop_reason, Some(StopReason::Interrupted));
    let state = interrupted.state.expect("interrupted");
    let text = serde_json::to_string(&state).expect("a state has a JSON form");
    let state: SerializedRunState = serde_json::from_str(&text).expect("a state reads");
    let approvals = approve_all(&state);
    let second = setup(script().split_off(1), true, true, vec![]);
    let resumed = second.agent.resume(&state, approvals, RunOptions::default());
    let result = block_on(resumed.expect("it resumes").result());
    assert_eq!(*second.log.lock().expect("unpoisoned"), ["lookup"]);
    assert_eq!(assistant_of(second.model.sent().first()), Some(expected_reply()));
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("Done.")));
}

/// FR-PD4: given the run of FR-PD1, when the run ends, then no event holds the provider data's
/// data; the first step's afterModel reply and the second step's afterModel ctx.messages do hold
/// it
#[test]
fn hooks_see_provider_data() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let record = Arc::clone(&seen);
    let mut watcher = Middleware::default();
    watcher.after_model = Some(Arc::new(
        move |ctx, reply: Message| -> BoxFuture<'static, Result<Decision, BoxError>> {
            record.lock().expect("unpoisoned").push((ctx.step, reply, ctx.messages.clone()));
            future::ready(Ok(Decision::Proceed)).boxed()
        },
    ));
    let Setup { agent, .. } = setup(script(), false, true, vec![watcher]);
    let run = agent.run("Look it up.", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.collect());
    assert!(!holds_provider_data(&events));
    let seen = seen.lock().expect("unpoisoned").clone();
    assert_eq!(seen.iter().map(|(step, _, _)| *step).collect::<Vec<_>>(), [1, 2]);
    assert_eq!(seen[0].1, expected_reply());
    let assistants: Vec<&Message> =
        seen[1].2.iter().filter(|message| matches!(message, Message::Assistant { .. })).collect();
    assert_eq!(assistants, [&expected_reply()]);
}

/// FR-PD5: given a history whose assistant message holds a provider-data part before its text and
/// two tool calls, when a run resumes from the reply checkpoint, and another resumes with the
/// pending batch of that reply, then each recovers exactly the two tool calls, the provider-data
/// part neither dropped from the history nor taken as a call; nothing throws
#[test]
fn provider_data_is_not_taken_as_a_call() {
    let turns = || vec![text_and_two_calls(), text(&["Done."])];
    let reply: Message = serde_json::from_value(json!({
        "role": "assistant",
        "content": [
            provider_data(),
            { "type": "text", "text": "Both." },
            { "type": "tool-call", "callId": "c1", "name": "lookup", "input": "{}" },
            { "type": "tool-call", "callId": "c2", "name": "send", "input": "{}" },
        ],
    }))
    .expect("a message");
    let tool_result_ids = |request: Option<&ModelRequest>| -> Vec<String> {
        let json = serde_json::to_value(request.expect("a model call")).expect("JSON");
        json["messages"]
            .as_array()
            .expect("messages")
            .iter()
            .filter(|message| message["role"] == "tool")
            .flat_map(|message| message["content"].as_array().cloned().unwrap_or_default())
            .map(|part| part["callId"].as_str().unwrap_or_default().to_owned())
            .collect()
    };

    // The reply checkpoint of a durable run whose `send` needs no approval.
    let port = Arc::new(save_port());
    let mut options = RunOptions::default();
    options.durable = Some(port.clone());
    let run = setup(turns(), false, false, vec![]).agent.run("Do both.", options);
    block_on(port.collect(run.expect("the run starts")));
    let saved = port.saved().into_iter().find(|save| point(save) == "reply");
    let Some(Save::Checkpoint { state, .. }) = saved else { panic!("no reply checkpoint") };
    let recovering = setup(vec![text(&["Done."])], false, false, vec![]);
    let mut options = RunOptions::default();
    options.durable = Some(Arc::new(save_port()));
    let recovered = recovering
        .agent
        .resume(&with_provider_data(&state), Approvals::new(), options)
        .expect("it recovers");
    let recovered = block_on(recovered.result());
    let mut log = recovering.log.lock().expect("unpoisoned").clone();
    log.sort();
    assert_eq!(log, ["lookup", "send"]);
    assert_eq!(assistant_of(recovering.model.sent().first()), Some(reply.clone()));
    assert_eq!(tool_result_ids(recovering.model.sent().first()), ["c1", "c2"]);
    assert_eq!(recovered.stop_reason, Some(StopReason::End));
    assert_eq!(recovered.output, Some(json!("Done.")));

    // The pending batch of an interrupt: `lookup` ran, `send` waits for approval.
    let first = setup(turns(), false, true, vec![]);
    let run = first.agent.run("Do both.", RunOptions::default()).expect("the run starts");
    let state = with_provider_data(&block_on(run.result()).state.expect("interrupted"));
    let approvals = approve_all(&state);
    let resumed = setup(vec![text(&["Done."])], false, true, vec![]);
    let result = resumed.agent.resume(&state, approvals, RunOptions::default());
    let result = block_on(result.expect("it resumes").result());
    assert_eq!(*resumed.log.lock().expect("unpoisoned"), ["send"]);
    assert_eq!(assistant_of(resumed.model.sent().first()), Some(reply));
    assert_eq!(tool_result_ids(resumed.model.sent().first()), ["c1", "c2"]);
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("Done.")));
}
