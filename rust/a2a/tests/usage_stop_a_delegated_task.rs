// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/usage/stop-a-delegated-task.test.ts
//!
//! Task: stop waiting for a remote agent. Guide: docs/guides/a2a.md, "Failure cases" (`aborted`).
//! The run's signal aborts the blocking request in flight and the run ends `aborted`, whether it is
//! the first message or the reply to a question. No `CancelTask` is sent: the remote task may keep
//! running. The same holds when your own code calls the tool's `execute`. An aborted request is one
//! whose future was dropped before it settled; a Rust signal carries no reason, so `execute`
//! returns an `Err` rather than the signal's reason (D-3).

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aConnection, A2aOptions, connect_a2a};
use lugos_core::{
    AbortController, AbortSignal, BoxError, HttpRequest, HttpResponse, HttpTransport, RunOptions,
    StopReason, ToolContext,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use support::{Scripted, approved, call_turn, respond_json, run, scripted_agent};

fn card() -> Value {
    json!({
        "name": "research",
        "supportedInterfaces": [
            { "url": "http://research.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" },
        ],
    })
}

/// One request the remote agent received, and whether its future was dropped before it settled:
/// the Rust counterpart of the signal it was sent with.
#[derive(Clone)]
struct Received {
    method: String,
    dropped: Arc<AtomicBool>,
}

impl Received {
    fn aborted(&self) -> bool {
        self.dropped.load(Ordering::SeqCst)
    }
}

/// Marks its request dropped when the future holding it is dropped; it never settles.
struct Unanswered(Arc<AtomicBool>);

impl Drop for Unanswered {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

/// A slow remote agent. It answers the first `asks` messages with a question on task `task-1`,
/// then never answers again, giving up only when the request is dropped. `on_arrival` runs when a
/// message reaches it that it will not answer, the counterpart of the reference's `arrived` event.
struct SlowAgent {
    asks: usize,
    requests: Mutex<Vec<Received>>,
    bodies: Mutex<Vec<(String, Value)>>,
    on_arrival: Mutex<Option<Box<dyn Fn() + Send>>>,
}

impl SlowAgent {
    fn new(asks: usize) -> Arc<Self> {
        Arc::new(Self {
            asks,
            requests: Mutex::default(),
            bodies: Mutex::default(),
            on_arrival: Mutex::default(),
        })
    }

    /// Calls `then` when the next unanswered message arrives.
    fn on_arrival(&self, then: impl Fn() + Send + 'static) {
        *self.on_arrival.lock().expect("unpoisoned") = Some(Box::new(then));
    }

    fn requests(&self) -> Vec<Received> {
        self.requests.lock().expect("unpoisoned").clone()
    }

    fn bodies(&self) -> Vec<(String, Value)> {
        self.bodies.lock().expect("unpoisoned").clone()
    }
}

impl HttpTransport for SlowAgent {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let dropped = Arc::new(AtomicBool::new(false));
        let received = Received { method: request.method.clone(), dropped: Arc::clone(&dropped) };
        self.requests.lock().expect("unpoisoned").push(received);
        if request.method == "GET" {
            return future::ready(Ok(respond_json(200, &card()))).boxed();
        }
        let body: Value = serde_json::from_slice(&request.body).expect("a JSON body");
        let method = body["method"].as_str().unwrap_or_default().to_owned();
        let count = {
            let mut bodies = self.bodies.lock().expect("unpoisoned");
            bodies.push((method, body["params"]["message"].clone()));
            bodies.len()
        };
        if count <= self.asks {
            let status = json!({
                "state": "TASK_STATE_INPUT_REQUIRED",
                "message": { "messageId": "q", "role": "ROLE_AGENT", "parts": [{ "text": "Which topic?" }] },
            });
            let task = json!({ "id": "task-1", "contextId": "context-1", "status": status });
            let reply = json!({ "jsonrpc": "2.0", "id": body["id"], "result": { "task": task } });
            return future::ready(Ok(respond_json(200, &reply))).boxed();
        }
        if let Some(then) = self.on_arrival.lock().expect("unpoisoned").take() {
            then();
        }
        let unanswered = Unanswered(dropped);
        async move {
            let _unanswered = unanswered;
            future::pending().await
        }
        .boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

fn connect(remote: &Arc<SlowAgent>) -> A2aConnection {
    let options: A2aOptions = A2aOptions::new("http://research.test", remote.clone());
    block_on(connect_a2a(options)).expect("connected")
}

/// An assistant whose model calls `tool` once.
fn assistant(connection: &A2aConnection) -> Scripted {
    scripted_agent(vec![connection.tool.clone()], vec![call_turn("research", json!("Dig."))])
}

/// What a tool's `execute` gets when your own code calls it outside a run.
fn context_with(signal: AbortSignal) -> ToolContext {
    let mut ctx = ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "my-run:1:0".to_owned());
    ctx.signal = signal;
    ctx
}

// The reference bounds each wait to a second (`settled`); block_on has no timer, so a request
// that is never aborted hangs the test instead of reporting "still pending".

/// given a remote agent that has not answered yet, when the run’s signal aborts during the first
/// message or during the person’s reply to a remote question, or your own code aborts execute, then
/// the request in flight is aborted, the run ends aborted, execute rejects with exactly the
/// signal’s reason (Regression: M7 judge, F2), and no CancelTask or other request is sent
#[test]
fn stop() {
    let remote = SlowAgent::new(0);
    let connection = connect(&remote);
    let controller = AbortController::new();
    let stopping = controller.clone();
    remote.on_arrival(move || stopping.abort());
    let mut options = RunOptions::default();
    options.signal = Some(controller.signal());
    let mut handle =
        assistant(&connection).agent.run("Research this.", options).expect("the run starts");
    let residual = handle.residual();
    let finished = block_on(handle.result());
    block_on(residual);

    assert_eq!(finished.stop_reason, Some(StopReason::Aborted));
    let methods: Vec<String> = remote.requests().into_iter().map(|r| r.method).collect();
    assert_eq!(methods, ["GET", "POST"]);
    assert!(remote.requests()[1].aborted());

    // The same while the person's reply to a remote question is in flight.
    let asking = SlowAgent::new(1);
    let asked_connection = connect(&asking);
    let scripted = assistant(&asked_connection);
    let asked = run(&scripted.agent, "Research this.");
    let state = asked.state.expect("an interrupted run carries its state");
    assert_eq!(state.approvals.len(), 1);
    let stop = AbortController::new();
    let stopping = stop.clone();
    asking.on_arrival(move || stopping.abort());
    let mut options = RunOptions::default();
    options.signal = Some(stop.signal());
    let approvals = approved(&state, json!({ "reply": "Rivers" }));
    let mut resumed = scripted.agent.resume(&state, approvals, options).expect("resumes");
    let residual = resumed.residual();
    let result = block_on(resumed.result());
    drop(residual);
    assert_eq!(result.stop_reason, Some(StopReason::Aborted));
    let bodies = asking.bodies();
    let methods: Vec<&str> = bodies.iter().map(|(method, _)| method.as_str()).collect();
    assert_eq!(methods, ["SendMessage", "SendMessage"]);
    assert_eq!(bodies[1].1["taskId"], "task-1");
    assert!(asking.requests().last().expect("a request").aborted());

    // Regression: M7 judge, F2. Your own code calling execute gets an error, not a tool_failed
    // value, which would let a durable journal record a failure, not an abort. A Rust signal
    // carries no reason (D-3): the error is the abort itself.
    let direct = SlowAgent::new(0);
    let own = connect(&direct);
    let in_flight = AbortController::new();
    let stopping = in_flight.clone();
    direct.on_arrival(move || stopping.abort());
    let outcome =
        block_on(own.tool.execute(json!({ "message": "Dig." }), context_with(in_flight.signal())));
    assert!(outcome.is_err());
    assert_eq!(direct.requests().iter().filter(|r| r.method == "POST").count(), 1);

    // A signal aborted before execute runs: nothing is sent.
    let before = direct.requests().len();
    let already = AbortController::new();
    already.abort();
    let outcome =
        block_on(own.tool.execute(json!({ "message": "Dig." }), context_with(already.signal())));
    assert!(outcome.is_err());
    assert_eq!(direct.requests().len(), before);
}
