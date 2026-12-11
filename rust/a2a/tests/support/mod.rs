// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The doubles of the A2A tests, the reference's `test/support/` (ADR 0027, section 6): the
//! in-process A2A server and its TCK executor (`server.ts`, `executor.ts`), the recording test
//! transport (`fetch.ts`), hand-written wire fixtures (`wire.ts`) and the lugos side of the runs
//! (`runs.ts`).
//!
//! The reference puts the official SDK's server behind a `Request => Response` adapter. Rust has no
//! such server, so this module answers a blocking JSON-RPC `SendMessage` as that server does for
//! the tests' executor, as `python/a2a/tests/support/server.py` does: the card at the well-known
//! path, the content-type and version checks, a task store, a direct message or a task as the
//! result, and the SDK's JSON-RPC errors. Task and context ids are sequential UUIDs. The wire
//! itself is judged against the reference's recorded exchanges (`conformance_exchanges.rs`).
#![allow(dead_code, clippy::missing_panics_doc)]

pub mod fixture;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, StreamExt};
use lugos_a2a::{A2aConnection, A2aOptions, connect_a2a};
use lugos_core::{
    Agent, AgentOptions, ApprovalAnswer, Approvals, BoxError, Budget, Effect, HttpRequest,
    HttpResponse, HttpTransport, ModelStreamPart, RunOptions, RunResult, SerializedRunState,
    StopReason, Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_testing::{FakeModel, fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// The agent's base URL; `.test` never resolves, and nothing but a handler answers it.
pub const AGENT_URL: &str = "http://agent.test";
/// Where the card is read, for the base URL `AGENT_URL`.
pub const CARD_URL: &str = "http://agent.test/.well-known/agent-card.json";
/// The JSON-RPC endpoint the default card declares.
pub const RPC_URL: &str = "http://agent.test/a2a";
/// A status timestamp fixed for every test.
pub const TIMESTAMP: &str = "2026-12-02T10:00:00Z";
/// The only JSON-RPC method lugos sends (ADR 0011, section 11).
pub const SEND_MESSAGE: &str = "SendMessage";

/// What the test transport calls: a server, or a hand-written wire fixture.
pub type Handler =
    Arc<dyn Fn(HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> + Send + Sync>;

/// Reads `value` as `T`, panicking on a malformed test value.
pub fn from_json<T: serde::de::DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).expect("a well-formed test value")
}

/// A response whose body is `text`, with a content type unless the body is empty.
pub fn respond(status: u16, text: &str, content_type: &str) -> HttpResponse {
    let headers = if text.is_empty() {
        vec![]
    } else {
        vec![("content-type".to_owned(), content_type.to_owned())]
    };
    let chunk: Result<Vec<u8>, BoxError> = Ok(text.as_bytes().to_vec());
    let chunks = if text.is_empty() { vec![] } else { vec![chunk] };
    HttpResponse { status, headers, body: stream::iter(chunks).boxed() }
}

/// A JSON response.
pub fn respond_json(status: u16, body: &Value) -> HttpResponse {
    respond(status, &body.to_string(), "application/json")
}

/// A handler from a function that answers at once.
pub fn handler(answer: impl Fn(HttpRequest) -> HttpResponse + Send + Sync + 'static) -> Handler {
    Arc::new(move |request| future::ready(Ok(answer(request))).boxed())
}

/// One `AgentInterface` of a card; `extra` adds fields.
pub fn json_rpc_interface(url: &str, version: &str, extra: Value) -> Value {
    let mut entry = json!({ "url": url, "protocolBinding": "JSONRPC", "protocolVersion": version });
    for (key, value) in extra.as_object().cloned().unwrap_or_default() {
        entry[key] = value;
    }
    entry
}

/// The test agent's card (FR-A2A1); `overrides` replaces top-level fields.
pub fn agent_card(overrides: Value) -> Value {
    let mut card = json!({
        "name": "Weather Agent",
        "description": "Answers questions about the weather.",
        "version": "1.2.0",
        "supportedInterfaces": [json_rpc_interface(RPC_URL, "1.0", json!({}))],
        "capabilities": { "streaming": false, "pushNotifications": false },
        "defaultInputModes": ["text/plain"],
        "defaultOutputModes": ["text/plain", "application/json"],
        "skills": [
            { "id": "forecast", "name": "Forecast", "description": "Gives the forecast for a city.", "tags": ["weather"] },
            { "id": "alerts", "name": "Alerts", "description": "Lists the weather alerts of a region.", "tags": ["weather"] },
        ],
    });
    for (key, value) in overrides.as_object().cloned().unwrap_or_default() {
        card[key] = value;
    }
    card
}

/// The card's URL under `base`, whose path has no query (ADR 0011, section 7).
pub fn card_url(base: &str) -> String {
    format!("{}/.well-known/agent-card.json", base.trim_end_matches('/'))
}

/// The value of the header `name`, compared without case.
pub fn header_of(headers: &[(String, String)], name: &str) -> Option<String> {
    headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.clone())
}

// ---------------------------------------------------------------------------------------------
// The executor (`executor.ts`)

/// The text artifact of a completed `tck-complete-task`.
pub const COMPLETE_TEXT: &str = "It is sunny.";
/// The questions of `tck-input-required` and `tck-multi-turn`, in order.
pub const QUESTIONS: [&str; 2] = ["Which city?", "Which day?"];
const BEHAVIOURS: [&str; 10] = [
    "tck-complete-task",
    "tck-message-response",
    "tck-input-required",
    "tck-multi-turn",
    "tck-reject-task",
    "tck-fail-task",
    "tck-cancel-task",
    "tck-auth-required",
    "tck-wait",
    "tck-throw",
];

/// The data artifact of a completed `tck-complete-task`.
pub fn complete_data() -> Value {
    json!({ "temperature": 21, "unit": "celsius" })
}

/// The status text and state of each failing behaviour.
pub fn failing(behaviour: &str) -> Option<(&'static str, &'static str)> {
    match behaviour {
        "tck-reject-task" => Some(("TASK_STATE_REJECTED", "The test agent rejects this task.")),
        "tck-fail-task" => Some(("TASK_STATE_FAILED", "The test agent failed.")),
        "tck-cancel-task" => Some(("TASK_STATE_CANCELED", "The test agent canceled this task.")),
        "tck-auth-required" => {
            Some(("TASK_STATE_AUTH_REQUIRED", "The test agent needs credentials."))
        }
        _ => None,
    }
}

/// One message the executor received.
#[derive(Debug, Clone, PartialEq)]
pub struct Seen {
    pub text: String,
    pub message_id: String,
    pub task_id: String,
    pub context_id: String,
    /// True when the message continued an existing task.
    pub follow_up: bool,
    pub tenant: Option<String>,
}

/// What the executor publishes for one message, as the SDK's event bus.
#[derive(Default)]
struct Bus {
    message: Option<Value>,
    task: Option<Value>,
    statuses: Vec<Value>,
    artifacts: Vec<Value>,
}

/// How the executor ended.
enum Outcome {
    Published,
    Waits,
    Throws,
}

#[derive(Default)]
struct Memory {
    seen: Vec<Seen>,
    behaviours: HashMap<String, Option<String>>,
    answers: HashMap<String, Vec<String>>,
    agent_messages: u32,
}

/// The executor of the TCK behaviours, chosen by the first word of the message that starts a
/// task; `question` holds the parts of the first question.
#[derive(Default)]
pub struct TckExecutor {
    question: Option<Value>,
    memory: Mutex<Memory>,
    on_wait: Mutex<Option<Box<dyn Fn() + Send>>>,
}

fn text_of(message: &Value) -> String {
    let parts = message.get("parts").and_then(Value::as_array).cloned().unwrap_or_default();
    let texts: Vec<&str> =
        parts.iter().filter_map(|part| part.get("text").and_then(Value::as_str)).collect();
    texts.join("\n")
}

impl TckExecutor {
    pub fn new() -> Arc<Self> {
        Arc::default()
    }

    /// An executor whose first question has these parts.
    pub fn asking(question: Value) -> Arc<Self> {
        Arc::new(Self { question: Some(question), ..Self::default() })
    }

    /// The messages it received.
    pub fn seen(&self) -> Vec<Seen> {
        self.memory.lock().expect("unpoisoned").seen.clone()
    }

    /// Calls `then` when the next `tck-wait` message reaches the executor.
    pub fn on_wait(&self, then: impl Fn() + Send + 'static) {
        *self.on_wait.lock().expect("unpoisoned") = Some(Box::new(then));
    }

    fn agent_message(memory: &mut Memory, ctx: &Seen, parts: Value) -> Value {
        memory.agent_messages += 1;
        json!({
            "messageId": format!("agent-message-{}", memory.agent_messages),
            "contextId": ctx.context_id, "taskId": ctx.task_id, "role": "ROLE_AGENT", "parts": parts,
        })
    }

    fn execute(&self, ctx: &Seen, task: Option<&Value>, bus: &mut Bus) -> Outcome {
        let mut memory = self.memory.lock().expect("unpoisoned");
        memory.seen.push(ctx.clone());
        let text = &ctx.text;
        if !ctx.follow_up {
            let behaviour = BEHAVIOURS
                .iter()
                .find(|name| text == *name || text.starts_with(&format!("{name} ")))
                .map(|name| (*name).to_owned());
            memory.behaviours.insert(ctx.task_id.clone(), behaviour);
        }
        let behaviour = memory.behaviours.get(&ctx.task_id).cloned().flatten().unwrap_or_default();
        let given = if ctx.follow_up {
            let mut given = memory.answers.get(&ctx.task_id).cloned().unwrap_or_default();
            given.push(text.clone());
            given
        } else {
            vec![]
        };
        memory.answers.insert(ctx.task_id.clone(), given.clone());
        let status = |memory: &mut Memory, bus: &mut Bus, state: &str, parts: Option<Value>| {
            let mut status = json!({ "state": state, "timestamp": TIMESTAMP });
            if let Some(parts) = parts {
                status["message"] = Self::agent_message(memory, ctx, parts);
            }
            bus.statuses.push(status);
        };
        let complete = |bus: &mut Bus, text: String| {
            bus.artifacts.push(json!({ "artifactId": "answer", "parts": [{ "text": text }] }));
        };
        if behaviour == "tck-message-response" {
            memory.agent_messages += 1;
            bus.message = Some(json!({
                "messageId": format!("agent-message-{}", memory.agent_messages),
                "contextId": ctx.context_id, "role": "ROLE_AGENT",
                "parts": [{ "text": COMPLETE_TEXT }, { "data": complete_data() }],
            }));
            return Outcome::Published;
        }
        bus.task = Some(task.cloned().unwrap_or_else(|| {
            json!({
                "id": ctx.task_id, "contextId": ctx.context_id,
                "status": { "state": "TASK_STATE_SUBMITTED", "timestamp": TIMESTAMP },
            })
        }));
        match behaviour.as_str() {
            "tck-complete-task" => {
                bus.artifacts
                    .push(json!({ "artifactId": "answer", "parts": [{ "text": COMPLETE_TEXT }] }));
                bus.artifacts.push(
                    json!({ "artifactId": "measures", "parts": [{ "data": complete_data() }] }),
                );
                status(&mut memory, bus, "TASK_STATE_COMPLETED", None);
            }
            "tck-input-required" if given.is_empty() => {
                let question = self.question.clone().unwrap_or(json!([{ "text": QUESTIONS[0] }]));
                status(&mut memory, bus, "TASK_STATE_INPUT_REQUIRED", Some(question));
            }
            "tck-input-required" => {
                complete(bus, format!("It is sunny in {}.", given[0]));
                status(&mut memory, bus, "TASK_STATE_COMPLETED", None);
            }
            "tck-multi-turn" if given.len() < QUESTIONS.len() => {
                let question = json!([{ "text": QUESTIONS[given.len()] }]);
                status(&mut memory, bus, "TASK_STATE_INPUT_REQUIRED", Some(question));
            }
            "tck-multi-turn" => {
                complete(bus, format!("It is sunny in {} on {}.", given[0], given[1]));
                status(&mut memory, bus, "TASK_STATE_COMPLETED", None);
            }
            "tck-wait" => {
                drop(memory);
                if let Some(then) = self.on_wait.lock().expect("unpoisoned").take() {
                    then();
                }
                return Outcome::Waits;
            }
            "tck-throw" => return Outcome::Throws,
            behaviour => {
                let (state, said) = failing(behaviour).map_or_else(
                    || ("TASK_STATE_FAILED", format!("No test behaviour for: {text}")),
                    |(state, said)| (state, said.to_owned()),
                );
                status(&mut memory, bus, state, Some(json!([{ "text": said }])));
            }
        }
        Outcome::Published
    }
}

// ---------------------------------------------------------------------------------------------
// The server (`server.ts`)

fn minor(version: &str) -> String {
    version.split('.').take(2).collect::<Vec<_>>().join(".")
}

fn interfaces(card: &Value) -> Vec<Value> {
    card.get("supportedInterfaces").and_then(Value::as_array).cloned().unwrap_or_default()
}

/// The server over `card` and `executor`, served under `base`; `handler_card` is the card its
/// request handler checks versions against, when it differs from the served one (VER-CLIENT-002).
pub fn a2a_server(
    card: Value,
    executor: Arc<TckExecutor>,
    handler_card: Option<Value>,
    base: &str,
) -> Handler {
    let served = card_url(base);
    let endpoints: Vec<String> = interfaces(&card)
        .iter()
        .filter_map(|entry| entry.get("url").and_then(Value::as_str).map(str::to_owned))
        .collect();
    let versions: Vec<String> = interfaces(handler_card.as_ref().unwrap_or(&card))
        .iter()
        .filter(|entry| entry.get("protocolBinding") == Some(&json!("JSONRPC")))
        .map(|entry| {
            minor(entry.get("protocolVersion").and_then(Value::as_str).unwrap_or_default())
        })
        .collect();
    let tasks: Arc<Mutex<(HashMap<String, Value>, u64)>> = Arc::default();
    Arc::new(move |request: HttpRequest| {
        let uuid = |tasks: &mut (HashMap<String, Value>, u64)| {
            tasks.1 += 1;
            format!("00000000-0000-4000-8000-{:012x}", tasks.1)
        };
        let url = request.url.split('?').next().unwrap_or_default().to_owned();
        if request.method == "GET" && url == served {
            return future::ready(Ok(respond_json(200, &card))).boxed();
        }
        if request.method != "POST" || !endpoints.contains(&url) {
            return future::ready(Ok(respond(404, "Not Found", "text/plain"))).boxed();
        }
        let failure = |id: Value, code: i64, message: &str| {
            let body = json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } });
            future::ready(Ok(respond_json(200, &body))).boxed()
        };
        let content_type = header_of(&request.headers, "content-type");
        let media = content_type.clone().unwrap_or_default();
        let media = media.split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
        if content_type.is_some() && media != "application/json" {
            return failure(Value::Null, -32005, "Unsupported Content-Type");
        }
        let Ok(body) = serde_json::from_slice::<Value>(&request.body) else {
            return failure(Value::Null, -32700, "Invalid JSON payload.");
        };
        let id = body.get("id").cloned().unwrap_or(Value::Null);
        let requested =
            header_of(&request.headers, "a2a-version").unwrap_or_else(|| "0.3".to_owned());
        if !versions.contains(&minor(&requested)) {
            return failure(id, -32009, &format!("A2A version {requested} is not supported"));
        }
        let params = body.get("params").cloned().unwrap_or(json!({}));
        let message = params.get("message").cloned().unwrap_or(json!({}));
        let tenant = params.get("tenant").and_then(Value::as_str).map(str::to_owned);
        let mut store = tasks.lock().expect("unpoisoned");
        let (task, task_id, context_id) = match message.get("taskId").and_then(Value::as_str) {
            Some(task_id) => match store.0.get(task_id) {
                Some(task) => {
                    let context = task["contextId"].as_str().unwrap_or_default().to_owned();
                    (Some(task.clone()), task_id.to_owned(), context)
                }
                None => {
                    drop(store);
                    return failure(id, -32001, &format!("Task not found: {task_id}"));
                }
            },
            None => {
                let task_id = uuid(&mut store);
                let context = message.get("contextId").and_then(Value::as_str).map(str::to_owned);
                let context = context.unwrap_or_else(|| uuid(&mut store));
                (None, task_id, context)
            }
        };
        let ctx = Seen {
            text: text_of(&message),
            message_id: message
                .get("messageId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            task_id: task_id.clone(),
            context_id: context_id.clone(),
            follow_up: task.is_some(),
            tenant,
        };
        let mut bus = Bus::default();
        drop(store);
        match executor.execute(&ctx, task.as_ref(), &mut bus) {
            Outcome::Waits => return future::pending().boxed(),
            Outcome::Throws => {
                bus.task =
                    bus.task.or_else(|| Some(json!({ "id": task_id, "contextId": context_id })));
                bus.statuses.push(json!({ "state": "TASK_STATE_FAILED", "timestamp": TIMESTAMP }));
            }
            Outcome::Published => {}
        }
        if let Some(reply) = bus.message {
            let body = json!({ "jsonrpc": "2.0", "id": id, "result": { "message": reply } });
            return future::ready(Ok(respond_json(200, &body))).boxed();
        }
        let mut stored =
            task.or(bus.task).unwrap_or_else(|| json!({ "id": task_id, "contextId": context_id }));
        let mut history =
            stored.get("history").and_then(Value::as_array).cloned().unwrap_or_default();
        history.push(message);
        for status in bus.statuses {
            if let Some(said) = status.get("message") {
                history.push(said.clone());
            }
            stored["status"] = status;
        }
        if !bus.artifacts.is_empty() {
            stored["artifacts"] = Value::Array(bus.artifacts);
        }
        stored["history"] = Value::Array(history);
        tasks.lock().expect("unpoisoned").0.insert(task_id, stored.clone());
        let body = json!({ "jsonrpc": "2.0", "id": id, "result": { "task": stored } });
        future::ready(Ok(respond_json(200, &body))).boxed()
    })
}

/// The server over `card` and `executor` under `AGENT_URL`.
pub fn server(card: Value, executor: &Arc<TckExecutor>) -> Handler {
    a2a_server(card, Arc::clone(executor), None, AGENT_URL)
}

// ---------------------------------------------------------------------------------------------
// The test transport (`fetch.ts`) and wire fixtures (`wire.ts`)

/// One request the client sent, as the test transport received it.
#[derive(Debug, Clone)]
pub struct Recorded {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    /// The parsed JSON body of a `POST`, else null.
    pub body: Value,
    pub rpc_method: Option<String>,
    /// The JSON-RPC `params` of a `POST`, `{}` when absent.
    pub params: Value,
    dropped: Arc<AtomicBool>,
}

impl Recorded {
    /// The value of the header `name`, compared without case.
    pub fn header(&self, name: &str) -> Option<String> {
        header_of(&self.headers, name)
    }

    /// Whether the request's future was dropped before it settled: the Rust counterpart of a
    /// `Request` whose signal aborted.
    pub fn aborted(&self) -> bool {
        self.dropped.load(Ordering::SeqCst)
    }
}

/// Sets its flag when it is dropped before `done`.
struct Settle {
    dropped: Arc<AtomicBool>,
    done: bool,
}

impl Drop for Settle {
    fn drop(&mut self) {
        if !self.done {
            self.dropped.store(true, Ordering::SeqCst);
        }
    }
}

/// An `HttpTransport` that records each request, answers it with `handler`, and refuses any
/// JSON-RPC method other than `SendMessage`, so that every A2A test enforces ACTS CLIENT-CAP-001.
pub struct TestTransport {
    handler: Handler,
    requests: Mutex<Vec<Recorded>>,
    refused: Mutex<Vec<String>>,
}

impl TestTransport {
    pub fn new(handler: Handler) -> Arc<Self> {
        Arc::new(Self { handler, requests: Mutex::default(), refused: Mutex::default() })
    }

    pub fn requests(&self) -> Vec<Recorded> {
        self.requests.lock().expect("unpoisoned").clone()
    }

    /// The `POST` requests, in order.
    pub fn posts(&self) -> Vec<Recorded> {
        self.requests().into_iter().filter(|recorded| recorded.method == "POST").collect()
    }

    /// The message of each `SendMessage`, in order.
    pub fn messages(&self) -> Vec<Value> {
        let sent =
            self.requests().into_iter().filter(|r| r.rpc_method.as_deref() == Some(SEND_MESSAGE));
        sent.map(|recorded| recorded.params.get("message").cloned().unwrap_or(json!({}))).collect()
    }

    /// The JSON-RPC methods other than `SendMessage` the client tried to send.
    pub fn refused(&self) -> Vec<String> {
        self.refused.lock().expect("unpoisoned").clone()
    }
}

impl HttpTransport for TestTransport {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let body: Value = if request.method == "POST" && !request.body.is_empty() {
            serde_json::from_slice(&request.body).expect("a JSON body")
        } else {
            Value::Null
        };
        let rpc_method = body.get("method").and_then(Value::as_str).map(str::to_owned);
        let dropped = Arc::new(AtomicBool::new(false));
        self.requests.lock().expect("unpoisoned").push(Recorded {
            method: request.method.clone(),
            url: request.url.clone(),
            headers: request.headers.clone(),
            params: body.get("params").cloned().unwrap_or(json!({})),
            body,
            rpc_method: rpc_method.clone(),
            dropped: Arc::clone(&dropped),
        });
        if request.method == "POST" && rpc_method.as_deref() != Some(SEND_MESSAGE) {
            let method = rpc_method.unwrap_or_else(|| "(no method)".to_owned());
            self.refused.lock().expect("unpoisoned").push(method.clone());
            let refusal: BoxError = format!("the test transport refuses {method}").into();
            return future::ready(Err(refusal)).boxed();
        }
        let answer = (self.handler)(request);
        async move {
            let mut settle = Settle { dropped, done: false };
            let answered = answer.await;
            settle.done = true;
            answered
        }
        .boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// Serves `card` under `base`, then answers the n-th JSON-RPC request with `replies[n]`, its `id`
/// replaced by the request's (a reply without an `id` is served as it is); anything else, or a
/// request past the last reply, gets a 404.
pub fn wire_fixture(base: &str, card: Value, replies: Vec<Value>) -> Handler {
    let at = card_url(base);
    let served = Arc::new(Mutex::new(0));
    handler(move |request| {
        if request.method == "GET" && request.url == at {
            return respond_json(200, &card);
        }
        let mut count = served.lock().expect("unpoisoned");
        if request.method != "POST" || *count >= replies.len() {
            return respond(404, "Not Found", "text/plain");
        }
        let mut reply = replies[*count].clone();
        *count += 1;
        let body: Value = serde_json::from_slice(&request.body).expect("a JSON body");
        if reply.get("id").is_some() {
            reply["id"] = body["id"].clone();
        }
        respond_json(200, &reply)
    })
}

// ---------------------------------------------------------------------------------------------
// The lugos side (`runs.ts`)

/// Stream parts from their JSON form.
pub fn parts(value: Value) -> Vec<ModelStreamPart> {
    from_json(value)
}

/// A model reply that calls the tool `name` once with `{ message }`, as `call-1`.
pub fn call_turn(name: &str, message: Value) -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "tool-call", "callId": "call-1", "name": name, "input": json!({ "message": message }).to_string() },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))
}

/// A model reply that ends the run with `text`.
pub fn text_turn(text: &str) -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))
}

/// An agent and its scripted model.
pub struct Scripted {
    pub agent: Agent,
    pub model: Arc<FakeModel>,
}

/// An agent over `tools` whose scripted model follows `script`, with a fixed clock and ids.
pub fn scripted_agent(tools: Vec<Arc<dyn Tool>>, script: Vec<Vec<ModelStreamPart>>) -> Scripted {
    let model = Arc::new(fake_model(script));
    let mut options = AgentOptions::default();
    options.name = "assistant".to_owned();
    options.tools = tools;
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("a2a-")));
    let agent = define_agent(model.clone(), Budget::new(6), options).expect("a valid agent");
    Scripted { agent, model }
}

/// The tool results the model request at `index` carries, in their JSON form; none past the last.
pub fn tool_results_in(model: &FakeModel, index: usize) -> Vec<Value> {
    let Some(request) = model.requests().into_iter().nth(index) else { return vec![] };
    let messages = serde_json::to_value(&request.messages).expect("JSON");
    let messages = messages.as_array().cloned().unwrap_or_default();
    messages
        .into_iter()
        .filter(|message| message["role"] == "tool")
        .flat_map(|message| message["content"].as_array().cloned().unwrap_or_default())
        .collect()
}

/// The one value the model receives from `call-1` of `weather`.
pub fn value(output: Value) -> Vec<Value> {
    vec![
        json!({ "type": "tool-result", "callId": "call-1", "name": "weather", "kind": "value", "output": output }),
    ]
}

/// The code of a tool result's error output.
pub fn code_of(result: &Value) -> Option<String> {
    result["output"]["code"].as_str().map(str::to_owned)
}

/// The message of the one tool result, which must be a `tool_failed` error.
pub fn failure(results: &[Value]) -> String {
    assert_eq!(results.len(), 1, "{results:?}");
    assert_eq!(results[0]["kind"], "error", "{results:?}");
    assert_eq!(code_of(&results[0]).as_deref(), Some("tool_failed"), "{results:?}");
    results[0]["output"]["message"].as_str().unwrap_or_default().to_owned()
}

/// Runs `agent` on `input` to its result.
pub fn run(agent: &Agent, input: &str) -> RunResult {
    block_on(agent.run(input, RunOptions::default()).expect("the run starts").result())
}

/// The state as a restarted process reads it back: through JSON text only.
pub fn through_json(state: &SerializedRunState) -> SerializedRunState {
    serde_json::from_str(&serde_json::to_string(state).expect("JSON")).expect("a state")
}

/// Every pending request of `state` approved with `content`.
pub fn approved(state: &SerializedRunState, content: Value) -> Approvals {
    let answer = ApprovalAnswer::Approved { input: None, content: Some(content) };
    state.approvals.iter().map(|request| (request.request_id.clone(), answer.clone())).collect()
}

/// Resumes `state`, after a JSON round trip, approving every pending request with `content`.
pub fn resume_approved(agent: &Agent, state: &SerializedRunState, content: Value) -> RunResult {
    let restored = through_json(state);
    let approvals = approved(&restored, content);
    let handle = agent.resume(&restored, approvals, RunOptions::default()).expect("resumes");
    block_on(handle.result())
}

/// The last result of `until_done`, and the question of every ask.
pub struct Done {
    pub result: RunResult,
    pub asked: Vec<String>,
}

/// Runs `agent`, resuming it approved with the next of `replies` each time it interrupts.
pub fn until_done(agent: &Agent, input: &str, replies: &[&str]) -> Done {
    let mut asked = Vec::new();
    let mut result = run(agent, input);
    while result.stop_reason == Some(StopReason::Interrupted) {
        let state = result.state.clone().expect("a state");
        let reply =
            replies.get(asked.len()).expect("the run asked more often than the test answers");
        asked.extend(state.approvals.iter().map(|request| {
            request.elicitation.as_ref().map(|e| e.message.clone()).unwrap_or_default()
        }));
        result = resume_approved(agent, &state, json!({ "reply": reply }));
    }
    Done { result, asked }
}

/// The idempotency keys a keyed tool saw.
pub type Keys = Arc<Mutex<Vec<String>>>;

/// `tool`, recording the idempotency key of each of its calls in `keys`.
pub fn keyed(tool: Arc<dyn Tool>, keys: &Keys) -> Arc<dyn Tool> {
    Arc::new(Keyed { tool, keys: Arc::clone(keys) })
}

struct Keyed {
    tool: Arc<dyn Tool>,
    keys: Keys,
}

impl Tool for Keyed {
    fn spec(&self) -> ToolSpec {
        self.tool.spec()
    }

    fn effect(&self) -> Effect {
        self.tool.effect()
    }

    fn needs_approval<'a>(
        &'a self,
        input: &'a Value,
        ctx: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        self.tool.needs_approval(input, ctx)
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.keys.lock().expect("unpoisoned").push(ctx.idempotency_key.clone());
        self.tool.execute(input, ctx)
    }
}

/// Connects to `handler` through a new test transport, with the options `configure` sets.
pub fn connect_with(
    handler: Handler,
    configure: impl FnOnce(&mut A2aOptions),
) -> (Arc<TestTransport>, A2aConnection) {
    let wire = TestTransport::new(handler);
    let mut options = A2aOptions::new(AGENT_URL, wire.clone());
    options.name = Some("weather".to_owned());
    configure(&mut options);
    (wire, block_on(connect_a2a(options)).expect("connected"))
}

/// The tool's call through an agent whose model calls it once with `message`, then ends.
pub fn call_once(tool: &Arc<dyn Tool>, message: &str) -> (RunResult, Vec<Value>) {
    let scripted = scripted_agent(
        vec![tool.clone()],
        vec![call_turn("weather", json!(message)), text_turn("Done.")],
    );
    let result = run(&scripted.agent, "Ask the remote agent.");
    (result, tool_results_in(&scripted.model, 1))
}
