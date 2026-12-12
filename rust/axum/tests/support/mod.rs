// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What the axum tests share: an executor for the work the router spawns, requests sent to an axum
//! application in process, and scripted agents whose `publish` tool needs the editor's approval.
//!
//! The crate depends on no JSON library, its tests included: [`Value`] is the one `lugos-core`
//! names in its public types, and a JSON text is parsed into it.
#![allow(dead_code)]

use axum::Router;
use axum::body::{Body, Bytes};
use axum::http::Request;
use axum::response::Response;
use futures::future::{self, BoxFuture};
use futures::stream::{BoxStream, FuturesUnordered, StreamExt};
use futures::task::{ArcWake, waker};
use futures::{FutureExt, Stream};
use lugos_ag_ui::{
    AguiActor, AguiApprovals, AguiRouterOptions, AguiStart, AguiStartContext, AguiStarted,
};
use lugos_core::{
    AbortSignal, Agent, AgentOptions, BoxError, Budget, Effect, FinishReason, HttpRequest,
    HttpResponse, JsonSchema, ModelPort, ModelStreamPart, ReportedUsage, Tool, ToolCall,
    ToolContext, ToolOutput, ToolSpec, UnifiedFinishReason, define_agent,
};
use lugos_hitl::{
    AskToolOptions, DeskOptions, MemoryApprovalStore, RecordOptions, ask_tool, create_approvals,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use std::collections::VecDeque;
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use tower_service::Service;

/// A JSON value, as `lugos-core`'s own types hold it.
pub type Value = <JsonSchema as std::ops::Index<&'static str>>::Output;

/// 2200-01-01T00:00:00Z: the time the reference recorded at.
pub const FUTURE: u64 = 7_258_118_400_000;
pub const DAY: u64 = 86_400_000;

pub fn json(text: &str) -> Value {
    text.parse().unwrap_or_else(|_| panic!("not JSON: {text}"))
}

pub fn text(value: &Value) -> String {
    value.as_str().unwrap_or_else(|| panic!("not a string: {value}")).to_owned()
}

/// A file of the repository.
pub fn read(path: &str) -> String {
    let path = format!("{}/../../{path}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path).unwrap_or_else(|_| panic!("{path} is readable"))
}

pub fn done<T: Send + 'static>(value: T) -> BoxFuture<'static, Result<T, BoxError>> {
    future::ready(Ok(value)).boxed()
}

// --- The executor ---

struct Woken(AtomicBool);

impl ArcWake for Woken {
    fn wake_by_ref(woken: &Arc<Self>) {
        woken.0.store(true, Ordering::SeqCst);
    }
}

/// The application's executor: it holds the work the router spawns and polls it only when the test
/// says so, on one thread. A future that waits for something nothing will do fails at once.
#[derive(Clone, Default)]
pub struct Tasks {
    queued: Arc<Mutex<Vec<BoxFuture<'static, ()>>>>,
    running: Arc<Mutex<FuturesUnordered<BoxFuture<'static, ()>>>>,
}

impl Tasks {
    /// The `spawn` function of a router.
    pub fn spawn(&self) -> impl Fn(BoxFuture<'static, ()>) + Send + Sync + 'static {
        let queued = Arc::clone(&self.queued);
        move |work| queued.lock().expect("unpoisoned").push(work)
    }

    /// How many works have not ended.
    pub fn open(&self) -> usize {
        self.queued.lock().expect("unpoisoned").len()
            + self.running.lock().expect("unpoisoned").len()
    }

    /// Polls the spawned work and `future` in turn until nothing moves; `future`'s value, if any.
    fn drive<T>(&self, future: impl Future<Output = T>) -> Option<T> {
        let mut future = pin!(future);
        let woken = Arc::new(Woken(AtomicBool::new(true)));
        let waker = waker(Arc::clone(&woken));
        let mut context = Context::from_waker(&waker);
        while woken.0.swap(false, Ordering::SeqCst) {
            let queued = std::mem::take(&mut *self.queued.lock().expect("unpoisoned"));
            let mut running = self.running.lock().expect("unpoisoned");
            running.extend(queued);
            while let Poll::Ready(Some(())) = running.poll_next_unpin(&mut context) {}
            drop(running);
            if let Poll::Ready(value) = future.as_mut().poll(&mut context) {
                return Some(value);
            }
            if !self.queued.lock().expect("unpoisoned").is_empty() {
                woken.0.store(true, Ordering::SeqCst);
            }
        }
        None
    }

    /// Runs `future` beside the spawned work.
    pub fn block_on<T>(&self, future: impl Future<Output = T>) -> T {
        self.drive(future).expect("the future waits for something nothing will do")
    }

    /// Lets the spawned work go as far as it can.
    pub fn settle(&self) {
        let stuck: Option<()> = self.drive(future::pending());
        assert!(stuck.is_none());
    }
}

// --- Requests ---

/// A request whose headers are `headers`.
pub fn request(method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> Request<Body> {
    let mut builder = Request::builder().method(method).uri(path);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    builder.body(Body::from(body.to_owned())).expect("a request")
}

/// A POST of a JSON body to `path`, as `actor`.
pub fn post(path: &str, actor: &str, body: &str) -> Request<Body> {
    request("POST", path, &[("content-type", "application/json"), ("x-actor", actor)], body)
}

/// The application's answer to `request`, as a server asks for it.
pub fn call(app: &Router, request: Request<Body>) -> BoxFuture<'static, Response> {
    let answer = app.clone().call(request);
    answer.map(|answer| answer.unwrap_or_else(|never| match never {})).boxed()
}

/// A whole answer.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub status: u16,
    pub content_type: Option<String>,
    pub text: String,
}

impl Answer {
    /// The events of a stream.
    pub fn events(&self) -> Vec<Value> {
        frames(&self.text)
    }

    /// The id of the first interrupt the run ended with.
    pub fn interrupt(&self) -> String {
        let events = self.events();
        let last = events.last().unwrap_or_else(|| panic!("no event: {self:?}"));
        text(&last["outcome"]["interrupts"][0]["id"])
    }
}

/// The events of an SSE text: each frame is `data: `, one JSON text on one line, then a blank line.
pub fn frames(text: &str) -> Vec<Value> {
    let data = text.split_inclusive("\n\n").map(|frame| {
        let data = frame.strip_prefix("data: ").and_then(|data| data.strip_suffix("\n\n"));
        data.unwrap_or_else(|| panic!("not a data frame: {frame:?}"))
    });
    data.map(json).collect()
}

/// Sends `request` and reads its whole answer.
pub fn send(tasks: &Tasks, app: &Router, request: Request<Body>) -> Answer {
    let response = tasks.block_on(call(app, request));
    let status = response.status().as_u16();
    let content_type = response.headers().get("content-type");
    let content_type = content_type.map(|value| value.to_str().expect("a type").to_owned());
    let bytes = tasks.block_on(axum::body::to_bytes(response.into_body(), usize::MAX));
    let text = String::from_utf8(bytes.expect("a body").to_vec()).expect("UTF-8");
    Answer { status, content_type, text }
}

/// A response's body, read chunk by chunk.
pub fn body_of(response: Response) -> BoxStream<'static, Bytes> {
    response.into_body().into_data_stream().map(|chunk| chunk.expect("a chunk")).boxed()
}

/// Reads `body` until a chunk holds an event of type `kind`.
pub fn read_until(tasks: &Tasks, body: &mut (impl Stream<Item = Bytes> + Unpin), kind: &str) {
    let wanted = format!("\"type\":\"{kind}\"");
    let found = tasks.block_on(body.any(|chunk| {
        let found = String::from_utf8_lossy(&chunk).contains(&wanted);
        future::ready(found)
    }));
    assert!(found, "no {kind}");
}

/// A `RunAgentInput` body with one user message.
pub fn run_body(run_id: &str) -> String {
    let message = r#"{"id":"user-1","role":"user","content":"Hello"}"#;
    format!(r#"{{"threadId":"t1","runId":"{run_id}","messages":[{message}]}}"#)
}

/// A body that answers the request `id` with `payload`.
pub fn resume_body(run_id: &str, id: &str, payload: &str) -> String {
    let entry = format!(r#"{{"interruptId":"{id}","status":"resolved","payload":{payload}}}"#);
    format!(r#"{{"threadId":"t1","runId":"{run_id}","messages":[],"resume":[{entry}]}}"#)
}

pub const APPROVED: &str = r#"{"answer":"approved"}"#;

// --- Agents ---

/// One model reply.
pub type Turn = Vec<ModelStreamPart>;

fn finish(unified: UnifiedFinishReason) -> ModelStreamPart {
    let usage =
        ReportedUsage { input_tokens: Some(4), output_tokens: Some(2), ..ReportedUsage::default() };
    ModelStreamPart::Finish {
        finish_reason: FinishReason { unified, raw: None },
        usage: Some(usage),
    }
}

/// A final reply.
pub fn says(reply: &str) -> Turn {
    vec![ModelStreamPart::TextDelta { delta: reply.to_owned() }, finish(UnifiedFinishReason::Stop)]
}

/// A reply that makes one tool call, with the call id `call-<name>`.
pub fn calls(name: &str, input: &str) -> Turn {
    let call = ToolCall {
        call_id: format!("call-{name}"),
        name: name.to_owned(),
        input: input.to_owned(),
    };
    vec![ModelStreamPart::ToolCall(call), finish(UnifiedFinishReason::ToolCalls)]
}

/// What the tools did: their names once started, then `<name>` or `<name> aborted` once ended.
#[derive(Clone, Default)]
pub struct Log {
    pub started: Arc<Mutex<Vec<String>>>,
    pub ended: Arc<Mutex<Vec<String>>>,
}

pub fn seen<T: Clone>(list: &Mutex<Vec<T>>) -> Vec<T> {
    list.lock().expect("unpoisoned").clone()
}

pub fn push<T>(list: &Mutex<Vec<T>>, value: T) {
    list.lock().expect("unpoisoned").push(value);
}

/// A tool that ends once `wait` fires, or the abort of its run; a `write` tool needs an approval.
pub struct TestTool {
    pub name: &'static str,
    pub effect: Effect,
    pub log: Log,
    pub wait: Option<AbortSignal>,
}

impl Tool for TestTool {
    fn spec(&self) -> ToolSpec {
        let description = format!("Runs {}.", self.name);
        let input_schema = JsonSchema::from_iter([("type".to_owned(), "object".into())]);
        ToolSpec { name: self.name.to_owned(), description, input_schema }
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        done(self.effect != Effect::Read)
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let (name, log, wait) = (self.name, self.log.clone(), self.wait.clone());
        async move {
            push(&log.started, name.to_owned());
            if let Some(wait) = wait {
                future::select(wait.fired().boxed(), ctx.signal.fired().boxed()).await;
            }
            let aborted = if ctx.signal.is_aborted() { " aborted" } else { "" };
            push(&log.ended, format!("{name}{aborted}"));
            Ok(ToolOutput::Value(format!("{name} done").into()))
        }
        .boxed()
    }
}

pub fn tool(name: &'static str, effect: Effect, log: &Log) -> Arc<dyn Tool> {
    Arc::new(TestTool { name, effect, log: log.clone(), wait: None })
}

/// The agent `name` with `tools`, whose own model says `script`.
pub fn agent(name: &str, script: Vec<Turn>, tools: Vec<Arc<dyn Tool>>) -> Agent {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options.tools = tools;
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids(&format!("{name}-"))));
    define_agent(Arc::new(fake_model(script)), Budget::new(6), options).expect("an agent")
}

/// The agent `name` of the reference's fixtures: `publish`, `archive` and `ask`, with no script.
pub fn fixture_agent(name: &str, log: &Log) -> Agent {
    let writing = ["publish", "archive"].map(|name| tool(name, Effect::Write, log));
    let tools = writing.into_iter().chain([ask_tool(AskToolOptions::default())]).collect();
    agent(name, Vec::new(), tools)
}

// --- The application's hooks ---

/// A header of a request.
pub fn header(request: &HttpRequest, name: &str) -> Option<String> {
    request.headers.iter().find(|(given, _)| given == name).map(|(_, value)| value.clone())
}

/// A response whose body is one text.
pub fn respond(status: u16, headers: &[(&str, &str)], text: &str) -> HttpResponse {
    let headers = headers.iter().map(|&(name, value)| (name.to_owned(), value.to_owned()));
    let body = futures::stream::iter([Ok(text.as_bytes().to_vec())]).boxed();
    HttpResponse { status, headers: headers.collect(), body }
}

/// Approvals over `store` at 2200-01-01: the actor is the `x-actor` header, else 401; the editor
/// alone may answer, while `consents` holds, and is asked for a day.
pub fn approvals(store: &Arc<MemoryApprovalStore>, consents: &Arc<AtomicBool>) -> AguiApprovals {
    let clock = Arc::new(fixed_clock(FUTURE, 0));
    let desk = create_approvals(DeskOptions::new(Arc::clone(store) as _, clock)).expect("a desk");
    let mut approvals = AguiApprovals::new(Arc::new(desk));
    approvals.actor = Some(Arc::new(|request| {
        done(match header(&request, "x-actor") {
            Some(actor) => AguiActor::Is(actor),
            None => AguiActor::Respond(respond(401, &[], "")),
        })
    }));
    let consents = Arc::clone(consents);
    approvals.can_answer = Some(Arc::new(move |actor, _, _| {
        done(consents.load(Ordering::SeqCst) && actor == "editor")
    }));
    approvals.assign = Some(Arc::new(|_, _| done(RecordOptions::new(["editor"], DAY))));
    approvals
}

/// The models of the next runs, in order.
pub type Queue = Arc<Mutex<VecDeque<Arc<dyn ModelPort>>>>;

/// The options of a router whose `start` runs "Publish." with the next queued model, if any.
pub fn options(tasks: &Tasks, queue: &Queue) -> AguiRouterOptions {
    let models = Arc::clone(queue);
    let start = move |_: AguiStartContext| {
        let mut start = AguiStart::new("Publish.", ());
        start.model = models.lock().expect("unpoisoned").pop_front();
        done(AguiStarted::Start(start))
    };
    AguiRouterOptions::new(start, tasks.spawn())
}
