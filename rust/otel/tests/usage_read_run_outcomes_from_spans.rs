// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/read-run-outcomes-from-spans.test.ts
//!
//! Task: tell failed runs and tool calls from stop reasons in your traces, across an approval
//! pause, a resume and a crash recovery. Each test is one scenario; the recording tracer is the
//! application's provider, which counts the spans that start and end.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    AgentEvent, Approvals, BoxError, CheckpointPoint, Conversation, Decision, JournalEntry,
    Middleware, RunOptions, Save, SavePort, SerializedRunState, StopReason, ToolError,
    ToolErrorCode, ToolOutput, Written,
};
use lugos_otel::{TraceOptions, TracedAgent, traced_agent};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{
    MemoryConversations, RecordingTracer, agent_with, approved, collect, returning, turn, with,
};

type Agent = lugos_core::Agent;

fn calls(calls: &[(&str, &str)]) -> Vec<lugos_core::ModelStreamPart> {
    let mut parts: Vec<Value> = calls
        .iter()
        .map(|(id, name)| json!({ "type": "tool-call", "callId": id, "name": name, "input": "{}" }))
        .collect();
    parts.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } }));
    turn(Value::Array(parts))
}

fn answer(text: &str) -> Vec<lugos_core::ModelStreamPart> {
    turn(json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))
}

fn traced(agent: Agent, tracer: &RecordingTracer) -> TracedAgent<Agent, (), RecordingTracer> {
    traced_agent(agent, TraceOptions::new(tracer.clone()))
}

fn lookup() -> Arc<dyn lugos_core::Tool> {
    returning("lookup", json!({ "status": "shipped" }))
}

/// FR-OT2: given a reply with a tool call that returns a tool_failed error and a tool call a
/// middleware denies, when the traced run ends, then the failed tool span has error.type
/// tool_failed and status ERROR, the denied one lugos.tool.result denied, no error.type and status
/// UNSET, and the other spans stay UNSET
#[test]
fn a_tool_error_fails_its_span_and_a_denial_does_not() {
    let tracer = RecordingTracer::default();
    let broken = with("archive", |_| {
        ToolOutput::Error(ToolError::new(ToolErrorCode::ToolFailed, "the archive is down"))
    });
    let mut guard = Middleware::default();
    guard.before_tool = Some(Arc::new(|_, call| {
        let decision = if call.name == "lookup" {
            json!({ "kind": "deny", "reason": "not allowed" })
        } else {
            json!({ "kind": "proceed" })
        };
        let decision: Decision = serde_json::from_value(decision).expect("a decision");
        future::ready(Ok(decision)).boxed()
    }));
    let turns = vec![calls(&[("call-fail", "archive"), ("call-deny", "lookup")]), answer("Done.")];
    let guarded = agent_with("support", "fake:model", turns, 4, |options| {
        options.tools = vec![broken, lookup()];
        options.middleware = vec![guard];
    });
    block_on(traced(guarded, &tracer).run("Go", RunOptions::default()).expect("starts").result());
    let failed = tracer.only("execute_tool archive");
    assert_eq!(failed.attr("error.type"), "tool_failed"); // the code, never the message
    assert!(failed.error);
    let denied = tracer.only("execute_tool lookup");
    assert_eq!(denied.attr("lugos.tool.result"), "denied");
    assert_eq!(denied.attr("error.type"), Value::Null);
    assert!(!denied.error);
    for span in tracer.spans().iter().filter(|span| !span.name.starts_with("execute_tool")) {
        assert!(!span.error, "{}", span.name);
    }
    let (started, ended) = tracer.counts();
    assert_eq!(started, ended);
}

/// given a run that reaches its step budget, when it ends max_steps, then the agent span has
/// lugos.stop_reason max_steps and status UNSET: a stop reason is a value, not an error
#[test]
fn a_stop_reason_is_a_value_not_an_error() {
    let tracer = RecordingTracer::default();
    let looping =
        agent_with("support", "fake:model", vec![calls(&[("c1", "lookup")])], 1, |options| {
            options.tools = vec![lookup()];
        });
    block_on(traced(looping, &tracer).run("Go", RunOptions::default()).expect("starts").result());
    let capped = tracer.only("invoke_agent support");
    assert_eq!(capped.attr("lugos.stop_reason"), "max_steps");
    assert!(!capped.error);
}

/// given a model stream cut before its finish, and an afterTool hook that throws, when each run
/// ends with run.error, then every span still open ends with status ERROR and error.type set to
/// the error code, else to its name
#[test]
fn a_run_error_fails_every_open_span() {
    let tracer = RecordingTracer::default();

    // A stream without `finish`: the run fails with the code model_incomplete.
    let cut = agent_with(
        "support",
        "fake:model",
        vec![turn(json!([{ "type": "text-delta", "delta": "Half" }]))],
        2,
        |_| {},
    );
    let result =
        block_on(traced(cut, &tracer).run("Go", RunOptions::default()).expect("starts").result());
    assert_eq!(result.error.and_then(|error| error.code).as_deref(), Some("model_incomplete"));
    let errored = tracer.only("invoke_agent support");
    assert_eq!(errored.attr("error.type"), "model_incomplete");
    assert!(errored.error);
    tracer.reset();

    // A hook that fails while the tool span is open: the error has no code, so its name is used.
    let mut audit = Middleware::default();
    audit.after_tool = Some(Arc::new(|_, _, _| {
        future::ready(Err::<Decision, BoxError>("the audit hook is broken".into())).boxed()
    }));
    let hooked =
        agent_with("support", "fake:model", vec![calls(&[("c1", "lookup")])], 4, |options| {
            options.tools = vec![lookup()];
            options.middleware = vec![audit];
        });
    let result = block_on(
        traced(hooked, &tracer).run("Go", RunOptions::default()).expect("starts").result(),
    );
    assert!(result.error.is_some());
    for name in ["execute_tool lookup", "invoke_agent support"] {
        let span = tracer.only(name);
        assert_eq!(span.attr("error.type"), "Error");
        assert!(span.error);
    }
    let attributes: Vec<_> = tracer.spans().into_iter().map(|span| span.attributes).collect();
    assert!(!serde_json::to_string(&attributes).expect("JSON").contains("audit hook"));
    let (started, ended) = tracer.counts();
    assert_eq!(started, ended);
}

/// A durable run's save port that keeps every save.
#[derive(Default)]
struct Saves(Mutex<Vec<Save>>);

impl SavePort for Saves {
    fn journal(&self) -> &[JournalEntry] {
        &[]
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        self.0.lock().expect("unpoisoned").push(save);
        future::ready(Ok(Written::Ok)).boxed()
    }
}

/// The interrupt of a run: its state and the id of its request.
fn paused(events: Vec<AgentEvent>) -> (SerializedRunState, String) {
    events
        .into_iter()
        .find_map(|event| match event {
            AgentEvent::Interrupt { request, state } => Some((*state, request.request_id)),
            _ => None,
        })
        .expect("the run paused")
}

fn approve(request_id: &str) -> Approvals {
    serde_json::from_value(json!({ request_id: { "answer": "approved" } })).expect("approvals")
}

/// given a tool call that needs approval and a durable run that crashed after its model call,
/// when one run pauses then resumes approved and the other is recovered, then the paused tool
/// span is interrupted, the resumed one keeps the run id and is resumed, and the recovered usage
/// counts in the agent span
#[test]
fn pauses_resumes_and_recoveries_are_told_apart() {
    let tracer = RecordingTracer::default();
    let publisher = |reply: Vec<lugos_core::ModelStreamPart>| {
        let agent = agent_with("support", "fake:model", vec![reply], 4, |options| {
            options.tools = vec![approved("publish")];
        });
        traced(agent, &tracer)
    };
    let events = collect(
        publisher(calls(&[("call-pub", "publish")]))
            .run("Publish the draft", RunOptions::default())
            .expect("starts"),
    );
    let (state, request_id) = paused(events);
    let waiting = tracer.only("execute_tool publish");
    assert_eq!(waiting.attr("lugos.interrupted"), true);
    assert_eq!(waiting.attr("lugos.stop_reason"), Value::Null); // only the agent span has it
    assert_eq!(tracer.only("invoke_agent support").attr("lugos.stop_reason"), "interrupted");
    let last = tracer.finished().last().map(|span| span.name.clone());
    assert_eq!(last.as_deref(), Some("invoke_agent support")); // children end first
    tracer.reset();

    let resumed =
        publisher(answer("Published.")).resume(&state, approve(&request_id), RunOptions::default());
    block_on(resumed.expect("resumes").result());
    assert_eq!(tracer.only("invoke_agent support").attr("lugos.run.id"), json!(state.run_id));
    let tool = tracer.only("execute_tool publish");
    assert_eq!(
        (tool.attr("gen_ai.tool.call.id"), tool.attr("lugos.resumed")),
        (json!("call-pub"), json!(true))
    );
    tracer.reset();

    // A durable run recovered from its model checkpoint: the recovered model call's usage counts
    // in the run's totals, with no chat span of its own.
    let writer = |input_tokens: u64| {
        let draft = turn(json!([
            { "type": "text-delta", "delta": "Draft." },
            { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": input_tokens, "outputTokens": 4 } },
        ]));
        agent_with::<()>("support", "fake:model", vec![draft], 2, |_| {})
    };
    let saves = Arc::new(Saves::default());
    let mut durable = RunOptions::default();
    durable.durable = Some(Arc::clone(&saves) as Arc<dyn SavePort>);
    block_on(writer(30).run("Write", durable).expect("starts").result()); // the run that crashed, untraced
    let checkpoint = saves.0.lock().expect("unpoisoned").iter().find_map(|save| match save {
        Save::Checkpoint { point: CheckpointPoint::Model, state } => Some(state.clone()),
        _ => None,
    });
    let checkpoint = checkpoint.expect("a model checkpoint");
    let mut options = RunOptions::default();
    options.durable = Some(Arc::new(Saves::default()));
    let recovered = traced(writer(12), &tracer).resume(&checkpoint, Approvals::new(), options);
    let recovered = block_on(recovered.expect("recovers").result());
    assert_eq!(tracer.named("chat ").len(), 1);
    assert_eq!(tracer.only("chat model").attr("gen_ai.usage.input_tokens"), 12);
    assert!(recovered.usage.input_tokens > 12);
    let agent_span = tracer.only("invoke_agent support");
    assert_eq!(agent_span.attr("gen_ai.usage.input_tokens"), json!(recovered.usage.input_tokens));
    let (started, ended) = tracer.counts();
    assert_eq!(started, ended);
}

/// given a run of a conversation paused for approval, when a second run resumes it from its state
/// alone, then the spans of both runs have the conversation's gen_ai.conversation.id
#[test]
fn a_resumed_run_keeps_its_conversation_id() {
    let tracer = RecordingTracer::default();
    let store = Arc::new(MemoryConversations::default());
    let turns = vec![calls(&[("call-pub", "publish")]), answer("Published.")];
    let agent = agent_with("support", "fake:model", turns, 4, |options| {
        options.tools = vec![approved("publish")];
    });
    let support = traced(agent, &tracer);

    let mut options = RunOptions::default();
    options.conversation = Some(Conversation::new(store.clone(), Some("conv-42".to_owned())));
    let (state, request_id) =
        paused(collect(support.run("Publish the draft", options).expect("starts")));
    let first = tracer.spans();
    assert!(!first.is_empty());
    for span in &first {
        assert_eq!(span.attr("gen_ai.conversation.id"), "conv-42");
    }
    tracer.reset();

    // The resume passes the store only: the conversation id comes from the saved state.
    let mut options = RunOptions::default();
    options.conversation = Some(Conversation::new(store, None));
    let resumed = support.resume(&state, approve(&request_id), options).expect("resumes");
    let result = block_on(resumed.result());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    let spans = tracer.spans();
    assert!(!spans.is_empty());
    for span in &spans {
        assert_eq!(span.attr("gen_ai.conversation.id"), "conv-42");
    }
}
