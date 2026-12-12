// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What the AG-UI tests share (the reference's `test/support/`): an executor for the work the
//! handler spawns, a client that posts a body and checks every frame it reads against the vendored
//! schema, scripted agents and tools, and a save port double.
#![allow(dead_code)]

pub mod router;
pub mod schema;

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream, FuturesUnordered, StreamExt};
use futures::task::{ArcWake, waker};
use lugos_ag_ui::{
    AguiHandlerOptions, AguiRequestContext, AguiStart, AguiStartContext, AguiStarted, InterruptsFn,
    RecordedInterrupts, Serve, agui_events, agui_handler,
};
use lugos_core::{
    AbortSignal, Agent, AgentEvent, AgentOptions, ApprovalRequest, Approvals, BoxError, Budget,
    CheckpointPoint, Effect, Elicitation, HttpBody, HttpRequest, HttpResponse, JournalEntry,
    ModelPort, ModelRequest, ModelStreamPart, RunOptions, Save, SavePort, SerializedRunState, Tool,
    ToolContext, ToolOutput, ToolSpec, Written, define_agent,
};
use lugos_testing::{FakeModel, fake_model, fixed_clock, sequential_ids};
use serde_json::{Map, Value, json};
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

/// A JSON file under `conformance/`.
pub fn read_json(path: &str) -> Value {
    let path = format!("{}/../../conformance/{path}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|_| panic!("{path} is readable"));
    serde_json::from_str(&text).unwrap_or_else(|_| panic!("{path} is JSON"))
}

// --- The executor ---

struct Woken(AtomicBool);

impl ArcWake for Woken {
    fn wake_by_ref(woken: &Arc<Self>) {
        woken.0.store(true, Ordering::SeqCst);
    }
}

/// The caller's executor: it holds the work the handler spawns and polls it only when the test
/// says so, on one thread. A future that waits for something nothing will do fails at once.
#[derive(Clone, Default)]
pub struct Tasks {
    queued: Arc<Mutex<Vec<BoxFuture<'static, ()>>>>,
    running: Arc<Mutex<FuturesUnordered<BoxFuture<'static, ()>>>>,
}

impl Tasks {
    /// The `spawn` function of a handler.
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

/// A `spawn` function as an application without a runtime writes it: one thread per request.
pub fn on_a_thread(work: BoxFuture<'static, ()>) {
    std::thread::spawn(|| futures::executor::block_on(work));
}

/// A gate a test opens once; waiting for it completes when it is open.
pub type Latch = lugos_core::AbortController;

// --- The client ---

/// The URL the client posts to; the handler answers it in process.
pub const RUN_URL: &str = "http://lugos.test/agents/assistant/runs";

/// A `RunAgentInput` body with one user message.
pub fn run_body(run_id: &str) -> Value {
    json!({
        "threadId": "t1",
        "runId": run_id,
        "state": {},
        "messages": [{ "id": "user-1", "role": "user", "content": "Hello" }],
        "tools": [],
        "context": [],
        "forwardedProps": {},
    })
}

/// A body whose `resume` entries resolve `interrupts` with an approval.
pub fn resume_body(run_id: &str, interrupts: &[&str]) -> Value {
    let mut body = run_body(run_id);
    let entries = interrupts.iter().map(|id| {
        json!({ "interruptId": id, "status": "resolved", "payload": { "answer": "approved" } })
    });
    body["resume"] = entries.collect();
    body
}

/// A POST of `body`, as the client sends it.
pub fn posted(body: &Value) -> HttpRequest {
    let headers = [("content-type", "application/json"), ("accept", "text/event-stream")];
    HttpRequest {
        method: "POST".to_owned(),
        url: RUN_URL.to_owned(),
        headers: headers.map(|(name, value)| (name.to_owned(), value.to_owned())).to_vec(),
        body: body.to_string().into_bytes(),
    }
}

/// The handler's answer to `body`, from a client whose signal never fires.
pub fn post(serve: &Serve, body: &Value) -> BoxFuture<'static, HttpResponse> {
    serve(posted(body), AbortSignal::default())
}

/// A header of a response.
pub fn header<'a>(response: &'a HttpResponse, name: &str) -> Option<&'a str> {
    response.headers.iter().find(|(given, _)| given == name).map(|(_, value)| value.as_str())
}

/// A whole body, as text.
pub async fn read_text(mut body: HttpBody) -> String {
    let mut bytes = Vec::new();
    while let Some(chunk) = body.next().await {
        bytes.extend(chunk.expect("a body never fails"));
    }
    String::from_utf8(bytes).expect("UTF-8")
}

/// Splits an SSE body into events: each frame is `data: `, one JSON text on one line, then a blank
/// line, and each event passes the AG-UI schema.
pub fn parse_frames(text: &str) -> Vec<Value> {
    let frames = text.split_inclusive("\n\n").map(|frame| {
        let data = frame.strip_prefix("data: ").and_then(|data| data.strip_suffix("\n\n"));
        let data = data.filter(|data| !data.contains('\n'));
        let data = data.unwrap_or_else(|| panic!("not a single-line data frame: {frame:?}"));
        let event: Value = serde_json::from_str(data).expect("a JSON text");
        assert!(schema::is_event(&event), "not an AG-UI 1.0 event: {event}");
        event
    });
    frames.collect()
}

/// The `type` of each event.
pub fn types_of(events: &[Value]) -> Vec<&str> {
    events.iter().map(|event| event["type"].as_str().expect("a type")).collect()
}

/// How many events have the type `kind`.
pub fn count(events: &[Value], kind: &str) -> usize {
    types_of(events).iter().filter(|each| **each == kind).count()
}

/// Checks a stream's sequence as the official client verifies it: the run opens first and closes
/// last, and messages, tool calls and steps open before they are used and close before the end.
pub fn verify(events: &[Value]) {
    let mut open: Vec<String> = Vec::new();
    for (index, event) in events.iter().enumerate() {
        let kind = event["type"].as_str().expect("a type");
        assert_eq!(index == 0, kind == "RUN_STARTED", "{kind} at {index}");
        let last = index + 1 == events.len();
        assert_eq!(last, kind == "RUN_FINISHED" || kind == "RUN_ERROR", "{kind} at {index}");
        let key = |name: &str| format!("{name} {}", event[name]);
        let (key, opens, closes) = match kind {
            "TEXT_MESSAGE_START" => (key("messageId"), true, false),
            "TEXT_MESSAGE_CONTENT" => (key("messageId"), false, false),
            "TEXT_MESSAGE_END" => (key("messageId"), false, true),
            "TOOL_CALL_START" => (key("toolCallId"), true, false),
            "TOOL_CALL_ARGS" => (key("toolCallId"), false, false),
            "TOOL_CALL_END" => (key("toolCallId"), false, true),
            "STEP_STARTED" => (key("stepName"), true, false),
            "STEP_FINISHED" => (key("stepName"), false, true),
            _ => continue,
        };
        assert_eq!(open.contains(&key), !opens, "{kind} of {key} at {index}");
        if opens {
            open.push(key);
        } else if closes {
            open.retain(|each| *each != key);
        }
    }
    assert!(open.is_empty(), "still open at the end: {open:?}");
}

/// What a client read of one run.
pub struct ClientRun {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub text: String,
    pub events: Vec<Value>,
}

impl ClientRun {
    /// The terminal event.
    pub fn last(&self) -> &Value {
        self.events.last().expect("an event")
    }
}

/// Posts `body`, reads the whole stream, and checks its frames and their sequence.
pub fn client_run(tasks: &Tasks, serve: &Serve, body: &Value) -> ClientRun {
    client_run_with(tasks, serve, body, AbortSignal::default())
}

/// [`client_run`], with the signal of the request.
pub fn client_run_with(
    tasks: &Tasks,
    serve: &Serve,
    body: &Value,
    signal: AbortSignal,
) -> ClientRun {
    let HttpResponse { status, headers, body } = tasks.block_on(serve(posted(body), signal));
    let text = tasks.block_on(read_text(body));
    assert_eq!(status, 200, "{text}");
    let events = parse_frames(&text);
    verify(&events);
    ClientRun { status, headers, text, events }
}

/// Reads a body chunk by chunk, each one a whole frame, until `until` holds for an event.
pub async fn read_until(body: &mut HttpBody, until: impl Fn(&Value) -> bool) -> Vec<Value> {
    let mut events = Vec::new();
    while let Some(chunk) = body.next().await {
        let text = String::from_utf8(chunk.expect("a chunk")).expect("UTF-8");
        events.extend(parse_frames(&text));
        if events.last().is_some_and(&until) {
            break;
        }
    }
    events
}

/// The frames a body already holds, read without running anything.
pub fn available(body: &mut HttpBody) -> Vec<Value> {
    let mut text = Vec::new();
    while let Some(Some(chunk)) = body.next().now_or_never() {
        text.extend(chunk.expect("a chunk"));
    }
    parse_frames(std::str::from_utf8(&text).expect("UTF-8"))
}

/// The run `agent` serves for one posted body, on "Question".
pub fn serve_once(agent: Agent) -> ClientRun {
    let tasks = Tasks::default();
    let serve = agui_handler(AguiHandlerOptions::new(agent, start, tasks.spawn()));
    client_run(&tasks, &serve, &run_body("r1"))
}

/// Whether `event` has the type `kind`.
pub fn is(kind: &'static str) -> impl Fn(&Value) -> bool {
    move |event| event["type"] == kind
}

// --- Agents ---

/// The model replies of a script.
pub type Script = Vec<Vec<ModelStreamPart>>;

/// A reply that streams `deltas`, calls `calls` (id, name and input text), then finishes, with 10
/// input and 5 output tokens reported.
pub fn reply(deltas: &[&str], calls: &[(&str, &str, &str)]) -> Vec<ModelStreamPart> {
    reply_using(deltas, calls, Some((10, 5)))
}

/// [`reply`], with the reported usage, or none.
pub fn reply_using(
    deltas: &[&str],
    calls: &[(&str, &str, &str)],
    usage: Option<(u64, u64)>,
) -> Vec<ModelStreamPart> {
    let deltas = deltas.iter().map(|delta| json!({ "type": "text-delta", "delta": delta }));
    let calls = calls.iter().map(|(call_id, name, input)| {
        json!({ "type": "tool-call", "callId": call_id, "name": name, "input": input })
    });
    let mut parts: Vec<Value> = deltas.chain(calls).collect();
    let unified =
        if parts.iter().any(|part| part["type"] == "tool-call") { "tool-calls" } else { "stop" };
    let mut finish = json!({ "type": "finish", "finishReason": { "unified": unified } });
    if let Some((input, output)) = usage {
        finish["usage"] = json!({ "inputTokens": input, "outputTokens": output });
    }
    parts.push(finish);
    parts.into_iter().map(|part| serde_json::from_value(part).expect("a part")).collect()
}

/// A reply whose model call fails with a `provider_error` of message `message`.
pub fn failure(message: &str, request_sent: bool) -> Vec<ModelStreamPart> {
    let error = json!({ "name": "LugosError", "message": message, "code": "provider_error" });
    vec![ModelStreamPart::Error { error, request_sent: Some(request_sent) }]
}

type Execute<C> =
    Arc<dyn Fn(ToolContext<C>) -> BoxFuture<'static, Result<ToolOutput, BoxError>> + Send + Sync>;

/// A tool written by hand, whose validation accepts every input.
pub struct TestTool<C = ()> {
    name: String,
    effect: Effect,
    approval: bool,
    asks: bool,
    execute: Execute<C>,
}

impl<C> TestTool<C> {
    /// A tool with its effect, that needs an approval when it only does not read.
    pub fn new(
        name: &str,
        effect: Effect,
        execute: impl Fn(ToolContext<C>) -> BoxFuture<'static, Result<ToolOutput, BoxError>>
        + Send
        + Sync
        + 'static,
    ) -> Self {
        let (name, approval) = (name.to_owned(), effect != Effect::Read);
        Self { name, effect, approval, asks: false, execute: Arc::new(execute) }
    }

    /// The same tool, run without an approval.
    #[must_use]
    pub fn unapproved(mut self) -> Self {
        self.approval = false;
        self
    }
}

impl<C: Send + Sync + 'static> Tool<C> for TestTool<C> {
    fn spec(&self) -> ToolSpec {
        let input_schema = Map::from_iter([("type".to_owned(), json!("object"))]);
        let description = format!("The {} tool.", self.name);
        ToolSpec { name: self.name.clone(), description, input_schema }
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext<C>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(self.approval)).boxed()
    }

    fn elicitation(&self, input: &Value) -> Option<Elicitation> {
        self.asks.then(|| serde_json::from_value(input.clone()).expect("a question"))
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        (self.execute)(ctx)
    }
}

/// A read tool that returns `output`.
pub fn tool<C: Send + Sync + 'static>(name: &str, output: Value) -> Arc<dyn Tool<C>> {
    let execute = move |_| future::ready(Ok(output.clone().into())).boxed();
    Arc::new(TestTool::new(name, Effect::Read, execute))
}

/// A read tool that fails with `message`.
pub fn crashing(name: &str, message: &'static str) -> Arc<dyn Tool> {
    Arc::new(TestTool::new(name, Effect::Read, move |_| future::ready(Err(message.into())).boxed()))
}

/// A `write` tool `publish` that needs an approval and returns `{ published: true }`.
pub fn publish() -> Arc<dyn Tool> {
    let execute = |_| future::ready(Ok(json!({ "published": true }).into())).boxed();
    Arc::new(TestTool::new("publish", Effect::Write, execute))
}

/// A tool `ask` whose input `{ message, requestedSchema }` it asks as is; run again with the
/// answer, it returns MCP's `ElicitResult`.
pub fn ask() -> Arc<dyn Tool> {
    let execute = |ctx: ToolContext| {
        future::ready(Ok(json!({ "action": "accept", "content": ctx.answer }).into())).boxed()
    };
    Arc::new(TestTool { asks: true, ..TestTool::new("ask", Effect::Read, execute) })
}

/// The options of an agent `assistant` with `tools`, a fixed clock and sequential ids.
pub fn agent_options<C>(tools: Vec<Arc<dyn Tool<C>>>) -> AgentOptions<C> {
    let mut options = AgentOptions::default();
    options.name = "assistant".to_owned();
    options.tools = tools;
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("lugos-")));
    options
}

/// An agent over `script`, of five steps at most, and its model.
pub fn scripted(script: Script, tools: Vec<Arc<dyn Tool>>) -> (Agent, Arc<FakeModel>) {
    scripted_with(script, Budget::new(5), agent_options(tools))
}

/// An agent over `script` with its own budget and options, and its model.
pub fn scripted_with<C: Send + Sync + 'static>(
    script: Script,
    budget: Budget,
    options: AgentOptions<C>,
) -> (Agent<C>, Arc<FakeModel>) {
    let model = Arc::new(fake_model(script));
    (define_agent(model.clone(), budget, options).expect("an agent"), model)
}

/// A `start` hook that always runs "Question".
pub fn start(_: AguiStartContext) -> BoxFuture<'static, Result<AguiStarted, BoxError>> {
    future::ready(Ok(AguiStart::new("Question", ()).into())).boxed()
}

/// Every event of a run on "Question".
pub fn events_of(agent: &Agent) -> Vec<AgentEvent> {
    let run = agent.run("Question", RunOptions::default()).expect("a run");
    futures::executor::block_on(run.collect())
}

/// The AG-UI events of `events` for the client's ids `t1` and `r1`, in their JSON form.
pub fn mapped(events: &[AgentEvent]) -> Vec<Value> {
    let events = agui_events(events, "t1", "r1", &RecordedInterrupts::new());
    events.iter().map(|event| serde_json::to_value(event).expect("JSON")).collect()
}

/// A model that streams one delta, then nothing: its stream is dropped when its call is aborted,
/// which `dropped` tells (divergence D-3).
#[derive(Default)]
pub struct SlowModel {
    pub dropped: Arc<AtomicBool>,
    pub calls: Arc<Mutex<usize>>,
    /// Called once the delta was read.
    pub after_delta: Option<Latch>,
}

impl ModelPort for SlowModel {
    fn id(&self) -> &str {
        "fake:model"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        struct Guard(Arc<AtomicBool>);
        impl Drop for Guard {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }
        *self.calls.lock().expect("unpoisoned") += 1;
        let (guard, after) = (Guard(self.dropped.clone()), self.after_delta.clone());
        let delta = ModelStreamPart::TextDelta { delta: "Streaming".to_owned() };
        let waiting = async move {
            let _guard = guard;
            if let Some(after) = after {
                after.abort();
            }
            future::pending().await
        };
        stream::iter([delta]).chain(stream::once(waiting)).boxed()
    }
}

// --- Durable runs ---

/// A save port that records each save and logs `<name>:<point>` when a save is issued and
/// `<name>:<point>:done` when it is answered, after letting other work run, so that a frame written
/// too early shows in between.
pub struct SavePortDouble {
    name: &'static str,
    log: Arc<Mutex<Vec<String>>>,
    journal: Vec<JournalEntry>,
    pub saves: Arc<Mutex<Vec<Save>>>,
}

/// The name of a save point.
pub fn point_of(save: &Save) -> &'static str {
    match save {
        Save::Checkpoint { point: CheckpointPoint::Created, .. } => "created",
        Save::Checkpoint { point: CheckpointPoint::Model, .. } => "model",
        Save::Checkpoint { .. } => "reply",
        Save::Interrupt { .. } => "interrupt",
        Save::Begin { .. } => "begin",
        Save::Settle { .. } => "settle",
        _ => "end",
    }
}

impl SavePortDouble {
    pub fn new(name: &'static str, log: &Arc<Mutex<Vec<String>>>) -> Arc<Self> {
        Self::with_journal(name, log, Vec::new())
    }

    pub fn with_journal(
        name: &'static str,
        log: &Arc<Mutex<Vec<String>>>,
        journal: Vec<JournalEntry>,
    ) -> Arc<Self> {
        Arc::new(Self { name, log: Arc::clone(log), journal, saves: Arc::default() })
    }

    /// The points saved so far.
    pub fn points(&self) -> Vec<&'static str> {
        self.saves.lock().expect("unpoisoned").iter().map(point_of).collect()
    }

    /// The state of the first `point` save that carries one.
    pub fn state(&self, point: &str) -> SerializedRunState {
        let saves = self.saves.lock().expect("unpoisoned");
        let found = saves.iter().find_map(|save| match save {
            Save::Checkpoint { state, .. }
            | Save::Interrupt { state }
            | Save::End { state, .. }
                if point_of(save) == point =>
            {
                Some(state.clone())
            }
            _ => None,
        });
        found.expect("a save with a state")
    }

    /// The journal key of the first begun tool call.
    pub fn begun(&self) -> String {
        let saves = self.saves.lock().expect("unpoisoned");
        let found = saves.iter().find_map(|save| match save {
            Save::Begin { entry } => Some(entry.key.clone()),
            _ => None,
        });
        found.expect("a begin save")
    }
}

impl SavePort for SavePortDouble {
    fn journal(&self) -> &[JournalEntry] {
        &self.journal
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        async move {
            let mark = format!("{}:{}", self.name, point_of(&save));
            self.saves.lock().expect("unpoisoned").push(save);
            self.log.lock().expect("unpoisoned").push(mark.clone());
            yield_now().await;
            self.log.lock().expect("unpoisoned").push(format!("{mark}:done"));
            Ok(Written::Ok)
        }
        .boxed()
    }
}

/// Lets every other future run once.
pub async fn yield_now() {
    let mut yielded = false;
    future::poll_fn(|context| {
        if std::mem::replace(&mut yielded, true) {
            return Poll::Ready(());
        }
        context.waker().wake_by_ref();
        Poll::Pending
    })
    .await;
}

/// A shared list that hooks and tools push into.
pub type Seen<T> = Arc<Mutex<Vec<T>>>;

/// What was pushed into `seen` so far.
pub fn seen<T: Clone>(seen: &Seen<T>) -> Vec<T> {
    seen.lock().expect("unpoisoned").clone()
}

/// Pushes `value` into `list`.
pub fn push<T>(list: &Seen<T>, value: T) {
    list.lock().expect("unpoisoned").push(value);
}

// --- Hooks ---

/// What a hook returns when it has nothing to wait for.
pub fn done<T: Send + 'static>(value: T) -> BoxFuture<'static, Result<T, BoxError>> {
    future::ready(Ok(value)).boxed()
}

/// A response a hook gives in place of a run.
pub fn respond(status: u16, text: &str) -> HttpResponse {
    let body = stream::iter([Ok(text.as_bytes().to_vec())]).boxed();
    HttpResponse { status, headers: Vec::new(), body }
}

/// Each call of an `interrupts` hook: the events and the request context.
pub type Heard = Seen<(Vec<AgentEvent>, AguiRequestContext)>;

/// When every request that [`recording`] recorded expires.
pub const EXPIRES_AT: &str = "2200-01-02T00:00:00.000Z";

/// An `interrupts` hook that records its calls in `heard`.
pub fn recording(heard: &Heard) -> InterruptsFn {
    let heard = heard.clone();
    Arc::new(move |events, ctx| {
        let ids = requests_of(&events).into_iter().map(|request| request.request_id);
        let recorded: RecordedInterrupts = ids.map(|id| (id, EXPIRES_AT.to_owned())).collect();
        push(&heard, (events, ctx));
        done(recorded)
    })
}

/// The requests of the `interrupt` events among `events`.
pub fn requests_of(events: &[AgentEvent]) -> Vec<ApprovalRequest> {
    let requests = events.iter().filter_map(|event| match event {
        AgentEvent::Interrupt { request, .. } => Some(request.clone()),
        _ => None,
    });
    requests.collect()
}

/// The request and the state of the first interrupt an application recorded.
pub fn paused(heard: &Heard) -> (ApprovalRequest, SerializedRunState) {
    let heard = seen(heard);
    let found = heard.iter().flat_map(|(events, _)| events).find_map(|event| match event {
        AgentEvent::Interrupt { request, state } => Some((request.clone(), (**state).clone())),
        _ => None,
    });
    found.expect("a recorded interrupt")
}

/// An approval of `request`.
pub fn approved(request: &ApprovalRequest) -> Approvals {
    let answers = json!({ request.request_id.clone(): { "answer": "approved" } });
    serde_json::from_value(answers).expect("approvals")
}
