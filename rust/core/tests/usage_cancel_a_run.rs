// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/cancel-a-run.test.ts
//!
//! Task: cancel a run when the user leaves: abort its signal, or stop reading its events.
//!
//! A Rust model call carries no signal: the run aborts it by dropping its stream, which ends the
//! port's work (divergence D-3). A consumer that stops reading drops the run's handle, which drops
//! the run. A run has one consumer by construction: `result` takes the handle by value, so the
//! reference's `run_consumed` test has no Rust counterpart.

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AbortSignal, AgentEvent, AgentOptions, BoxError, Budget, Decision, Effect,
    Message, Middleware, ModelPort, ModelRequest, ModelStreamPart, OutputSchema, RunOptions,
    RunResult, StopReason, Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

fn parts(value: Value) -> Vec<ModelStreamPart> {
    serde_json::from_value(value).expect("stream parts")
}

/// Sets its flag when dropped: a real adapter releases its HTTP connection there.
struct Closed(Arc<AtomicBool>);

impl Drop for Closed {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

/// A model that streams `first`, then waits forever (it ignores the abort), or streams `then`.
struct Model {
    id: &'static str,
    first: Vec<ModelStreamPart>,
    then: Option<Vec<ModelStreamPart>>,
    calls: AtomicUsize,
    closed: Arc<AtomicBool>,
}

fn model(id: &'static str, first: Value, then: Option<Value>) -> Arc<Model> {
    Arc::new(Model {
        id,
        first: parts(first),
        then: then.map(parts),
        calls: AtomicUsize::new(0),
        closed: Arc::new(AtomicBool::new(false)),
    })
}

impl ModelPort for Model {
    fn id(&self) -> &str {
        self.id
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let guard = Closed(Arc::clone(&self.closed));
        let rest = match &self.then {
            Some(then) => stream::iter(then.clone()).boxed(),
            None => stream::pending().boxed(),
        };
        // The guard lives as long as the stream: dropping the stream drops it.
        stream::iter(self.first.clone())
            .chain(rest)
            .map(move |part| {
                let _alive = &guard;
                part
            })
            .boxed()
    }
}

fn agent(name: &str, model: Arc<dyn ModelPort>, steps: u64) -> lugos_core::Agent {
    let mut options = AgentOptions::<()>::default();
    options.name = name.to_owned();
    define_agent(model, Budget::new(steps), options).expect("a valid agent")
}

fn with_signal(signal: AbortSignal) -> RunOptions {
    let mut options = RunOptions::default();
    options.signal = Some(signal);
    options
}

/// given a model stream in flight, when the caller aborts the signal, then the model sees the
/// abort and the run ends with aborted at once, without waiting for a port that ignores its
/// signal; the model call is still charged, and a port that honours its signal stops its own work
#[test]
fn an_abort_during_the_model_stream_ends_the_run_at_once() {
    // This port streams a delta, then never ends.
    let slow = model("test:slow", json!([{ "type": "text-delta", "delta": "Let me think" }]), None);
    let leave = AbortController::new();

    let mut run = agent("slow", slow.clone(), 1)
        .run("Hi", with_signal(leave.signal()))
        .expect("the run starts");
    let mut events = Vec::new();
    while let Some(event) = block_on(run.next()) {
        if matches!(event, AgentEvent::TextDelta { .. }) {
            leave.abort();
        }
        events.push(event);
    }

    // The run dropped the model's stream: that is how a Rust model call sees the abort, and the
    // port's own work, owned by its stream, ends with it.
    assert!(slow.closed.load(Ordering::SeqCst));
    let tail = serde_json::to_value(&events[events.len() - 2..]).expect("JSON");
    assert_eq!(tail[0]["type"], json!("usage"));
    assert_eq!(tail[0]["usage"]["estimated"], json!(true));
    assert_eq!(tail[1], json!({ "type": "run.finished", "stopReason": "aborted" }));
    assert_eq!(block_on(run.result()).stop_reason, Some(StopReason::Aborted));
}

/// A tool that never settles and keeps the signal it was given.
struct Stubborn {
    signal: Arc<Mutex<Option<AbortSignal>>>,
}

impl Tool for Stubborn {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({ "name": "report", "description": "Build a long report.", "inputSchema": { "type": "object" } }))
            .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        *self.signal.lock().expect("unpoisoned") = Some(ctx.signal);
        future::pending().boxed()
    }
}

/// given a tool that ignores its signal, when the caller aborts during the tool call, then the run
/// ends with aborted without waiting for the tool
#[test]
fn an_abort_during_a_tool_call_does_not_wait_for_the_tool() {
    let signal = Arc::new(Mutex::new(None));
    let calls = json!([
        { "type": "tool-call", "callId": "c1", "name": "report", "input": "{}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 5, "outputTokens": 5 } },
    ]);
    let mut options = AgentOptions::<()>::default();
    options.name = "reporter".to_owned();
    options.tools = vec![Arc::new(Stubborn { signal: Arc::clone(&signal) })];
    let scripted = model("test:scripted", calls, Some(json!([])));
    let agent = define_agent(scripted, Budget::new(2), options).expect("a valid agent");
    let leave = AbortController::new();

    let run = agent.run("Report.", with_signal(leave.signal())).expect("the run starts");
    let mut result = run.result().boxed();
    // The run goes as far as it can: it now waits for the tool.
    assert!((&mut result).now_or_never().is_none());
    assert!(signal.lock().expect("unpoisoned").is_some());
    leave.abort();

    let result = result.now_or_never().expect("the run ended at once");
    assert_eq!(result.stop_reason, Some(StopReason::Aborted));
    assert!(signal.lock().expect("unpoisoned").as_ref().is_some_and(AbortSignal::is_aborted));
}

/// given a consumer that breaks out of the events before reading result, when it breaks during a
/// long model stream, then the run is aborted: the model sees its signal, its stream is closed,
/// and result ends with aborted
#[test]
fn a_consumer_that_stops_reading_drops_the_run_and_closes_the_stream() {
    let deltas: Vec<Value> =
        (0..1000).map(|_| json!({ "type": "text-delta", "delta": "more " })).collect();
    let long = model(
        "test:long",
        Value::Array(deltas),
        Some(json!([{ "type": "finish", "finishReason": { "unified": "stop" } }])),
    );

    let mut run = agent("chat", long.clone(), 1).run("Hi", RunOptions::default()).expect("starts");
    while let Some(event) = block_on(run.next()) {
        if matches!(event, AgentEvent::TextDelta { .. }) {
            break;
        }
    }
    assert!(!long.closed.load(Ordering::SeqCst));
    // In Rust a consumer that stops reading drops the handle: the run is dropped with it, and so
    // is the model's stream, which a real adapter closes its connection on.
    drop(run);

    assert!(long.closed.load(Ordering::SeqCst));
}

/// given a consumer that breaks out at the terminal event, when it breaks, then nothing is
/// aborted and result holds the answer
#[test]
fn breaking_at_the_terminal_event_keeps_the_answer() {
    let hello = model(
        "test:scripted",
        json!([
            { "type": "text-delta", "delta": "Hello." },
            { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 3, "outputTokens": 2 } },
        ]),
        Some(json!([])),
    );
    let mut run = agent("chat", hello, 1).run("Hi", RunOptions::default()).expect("starts");

    while let Some(event) = block_on(run.next()) {
        if matches!(event, AgentEvent::RunFinished { .. }) {
            break;
        }
    }

    assert_eq!(
        serde_json::to_value(block_on(run.result())).expect("JSON"),
        json!({ "stopReason": "end", "output": "Hello.", "usage": { "inputTokens": 3, "outputTokens": 2 } })
    );
}

/// A model that calls `lookup`, then answers `{"ok":true}` once it saw the tool result.
struct ToolThenText;

impl ModelPort for ToolThenText {
    fn id(&self) -> &str {
        "test:scripted"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let called = request.messages.iter().any(|message| matches!(message, Message::Tool { .. }));
        let (first, finish) = if called {
            (json!({ "type": "text-delta", "delta": r#"{"ok":true}"# }), "stop")
        } else {
            (
                json!({ "type": "tool-call", "callId": "c1", "name": "lookup", "input": "{}" }),
                "tool-calls",
            )
        };
        let finish = json!({ "type": "finish", "finishReason": { "unified": finish }, "usage": { "inputTokens": 1, "outputTokens": 1 } });
        stream::iter(parts(json!([first, finish]))).boxed()
    }
}

struct Lookup;

impl Tool for Lookup {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({ "name": "lookup", "description": "Look something up.", "inputSchema": { "type": "object" } }))
            .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok(ToolOutput::Value(json!("found")))).boxed()
    }
}

/// given a middleware hook or an output validator that never settles, when the caller aborts
/// while it waits, then the run ends with aborted at once, without waiting for it
#[test]
fn an_abort_while_a_hook_or_validator_waits_ends_the_run_at_once() {
    // e.g. a policy service that never answers
    fn stuck() -> BoxFuture<'static, Result<Decision, BoxError>> {
        future::pending().boxed()
    }
    let mut waiting = Vec::new();
    let mut before_model = Middleware::default();
    before_model.before_model = Some(Arc::new(|_| stuck()));
    waiting.push(before_model);
    let mut after_model = Middleware::default();
    after_model.after_model = Some(Arc::new(|_, _| stuck()));
    waiting.push(after_model);
    let mut before_tool = Middleware::default();
    before_tool.before_tool = Some(Arc::new(|_, _| stuck()));
    waiting.push(before_tool);
    let mut after_tool = Middleware::default();
    after_tool.after_tool = Some(Arc::new(|_, _, _| stuck()));
    waiting.push(after_tool);
    let options = |name: &str| {
        let mut options = AgentOptions::<()>::default();
        options.name = name.to_owned();
        options.tools = vec![Arc::new(Lookup) as Arc<dyn Tool>];
        options
    };
    let mut agents: Vec<lugos_core::Agent> = waiting
        .into_iter()
        .map(|middleware| {
            let mut options = options("hooked");
            options.middleware = vec![middleware];
            define_agent(Arc::new(ToolThenText), Budget::new(3), options).expect("a valid agent")
        })
        .collect();
    let mut validated = options("validated");
    let mut schema = OutputSchema::new(serde_json::Map::new(), Ok);
    schema.schema.insert("type".to_owned(), json!("object"));
    schema.check = Arc::new(|_| future::pending().boxed());
    validated.output = Some(schema);
    agents.push(define_agent(Arc::new(ToolThenText), Budget::new(3), validated).expect("valid"));

    for agent in agents {
        let leave = AbortController::new();
        let run = agent.run("Go.", with_signal(leave.signal())).expect("the run starts");
        let mut result = run.result().boxed();
        // The run goes as far as it can: it now waits for the stuck hook or validator.
        assert!((&mut result).now_or_never().is_none());
        leave.abort();
        // A run that waited for it would not be ready now.
        let outcome: RunResult = result.now_or_never().expect("the run ended at once");
        assert_eq!(outcome.stop_reason, Some(StopReason::Aborted));
    }
}
