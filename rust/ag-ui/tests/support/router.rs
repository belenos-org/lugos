// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Scripted agents behind the router (the reference's `packages/elysia/test/support/runs.ts` and
//! `client.ts`): per-run scripted models handed out by `start`, approval tools that record what
//! they ran, a clock the test moves (starting at 2200-01-01), the router's hooks as policies a
//! test changes between requests, and raw requests whose streams are checked frame by frame.

use super::{
    Latch, Script, Seen, Tasks, done, header, parse_frames, push, read_text, reply_using, respond,
    seen, verify,
};
use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_ag_ui::{
    ActorFn, AguiApprovals, AguiAssignContext, AguiDesk, AguiRouterOptions, AguiStart,
    AguiStartContext, AssignFn, CanAnswerFn, Serve, agui_router,
};
use lugos_core::{
    AbortSignal, Agent, AgentEvent, AgentOptions, ApprovalAnswer, ApprovalRecord, ApprovalStore,
    ApprovalWrite, BoxError, Budget, Clock, Effect, Elicitation, HttpRequest, HttpResponse,
    ModelPort, Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_hitl::{
    AnswerInput, AnswerOutcome, ApprovalDesk, AskToolOptions, DeskOptions, MemoryApprovalStore,
    RecordOptions, ResumeReadiness, ask_tool, create_approvals, memory_approval_store,
};
use lugos_testing::{FakeModel, fake_model, fixed_clock, sequential_ids};
use serde_json::{Map, Value, json};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// 2200-01-01T00:00:00Z: the server's clock wherever a client drives an interrupt.
pub const FUTURE: u64 = 7_258_118_400_000;
pub const DAY: u64 = 86_400_000;
/// The origin of every request; the router answers it in process.
pub const ORIGIN: &str = "http://lugos.test";

/// The caller's context: a marker that tools record.
pub type Marker = String;

/// A clock that reads the time the test sets.
pub struct MovableClock(AtomicU64);

impl MovableClock {
    pub fn new(start: u64) -> Arc<Self> {
        Arc::new(Self(AtomicU64::new(start)))
    }

    pub fn set(&self, time: u64) {
        self.0.store(time, Ordering::SeqCst);
    }
}

impl Clock for MovableClock {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

// --- Scripts ---

/// A final text reply streamed in `deltas`.
pub fn text_turn(deltas: &[&str]) -> Script {
    vec![reply_using(deltas, &[], Some((4, 2)))]
}

/// A reply that makes each tool call `(name, input)`, with the call id `call-<name>`.
pub fn call_turn(calls: &[(&str, Value)]) -> Script {
    let calls: Vec<(String, &str, String)> = calls
        .iter()
        .map(|(name, input)| (format!("call-{name}"), *name, input.to_string()))
        .collect();
    let calls: Vec<(&str, &str, &str)> =
        calls.iter().map(|(id, name, input)| (id.as_str(), *name, input.as_str())).collect();
    vec![reply_using(&[], &calls, Some((4, 2)))]
}

/// A reply that calls each named tool with `{ text: 'draft' }`.
pub fn tool_turn(names: &[&str]) -> Script {
    let calls: Vec<(&str, Value)> =
        names.iter().map(|name| (*name, json!({ "text": "draft" }))).collect();
    call_turn(&calls)
}

/// An MCP form with a required string, a required integer and an optional single-select.
pub fn form() -> Value {
    json!({
        "type": "object",
        "properties": {
            "title": { "type": "string", "minLength": 1 },
            "copies": { "type": "integer", "minimum": 1 },
            "format": { "type": "string", "enum": ["paper", "ebook"] },
        },
        "required": ["title", "copies"],
    })
}

/// The input of an `ask` call with [`form`].
pub fn ask_input() -> Value {
    json!({ "message": "Which book, and how many copies?", "requestedSchema": form() })
}

/// Content that [`form`] accepts.
pub fn content() -> Value {
    json!({ "title": "Dune", "copies": 2, "format": "paper" })
}

/// The `responseSchema` of an elicitation interrupt for [`form`] (ADR 0007, section 4).
pub fn response_schema() -> Value {
    json!({ "oneOf": [
        {
            "type": "object",
            "properties": { "action": { "const": "accept" }, "content": form() },
            "required": ["action", "content"],
            "additionalProperties": false,
        },
        {
            "type": "object",
            "properties": { "action": { "enum": ["decline", "cancel"] } },
            "required": ["action"],
            "additionalProperties": false,
        },
    ] })
}

// --- Tools ---

/// What the tools did: each start, and each completion as
/// `{ name, input, marker, aborted }`.
#[derive(Clone, Default)]
pub struct Log {
    pub started: Seen<String>,
    pub ran: Seen<Value>,
}

impl Log {
    /// The tools that started, in order.
    pub fn started(&self) -> Vec<String> {
        seen(&self.started)
    }

    /// The names of the tool calls that completed, in order.
    pub fn ran(&self) -> Vec<String> {
        seen(&self.ran).iter().map(|ran| text(&ran["name"])).collect()
    }
}

/// A `write` tool that needs an approval. It records each start, and each completion after `wait`.
pub struct ApprovalTool {
    name: String,
    log: Log,
    wait: Option<AbortSignal>,
}

pub fn approval_tool(name: &str, log: &Log) -> Arc<dyn Tool<Marker>> {
    waiting_tool(name, log, None)
}

pub fn waiting_tool(name: &str, log: &Log, wait: Option<AbortSignal>) -> Arc<dyn Tool<Marker>> {
    Arc::new(ApprovalTool { name: name.to_owned(), log: log.clone(), wait })
}

impl Tool<Marker> for ApprovalTool {
    fn spec(&self) -> ToolSpec {
        let input_schema = Map::from_iter([("type".to_owned(), json!("object"))]);
        let description = format!("Runs {}.", self.name);
        ToolSpec { name: self.name.clone(), description, input_schema }
    }

    fn effect(&self) -> Effect {
        Effect::Write
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext<Marker>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        done(true)
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<Marker>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let (name, log, wait) = (self.name.clone(), self.log.clone(), self.wait.clone());
        async move {
            push(&log.started, name.clone());
            if let Some(wait) = wait {
                wait.fired().await;
            }
            let aborted = ctx.signal.is_aborted();
            let marker = ctx.context.as_str();
            push(
                &log.ran,
                json!({ "name": name, "input": input, "marker": marker, "aborted": aborted }),
            );
            Ok(json!(format!("{name} done")).into())
        }
        .boxed()
    }
}

/// The `ask` tool of `lugos-hitl`, which logs each run of its `execute`.
struct LoggedAsk {
    inner: Arc<dyn Tool<Marker>>,
    log: Log,
}

impl Tool<Marker> for LoggedAsk {
    fn spec(&self) -> ToolSpec {
        self.inner.spec()
    }

    fn effect(&self) -> Effect {
        self.inner.effect()
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        self.inner.validate(input)
    }

    fn elicitation(&self, input: &Value) -> Option<Elicitation> {
        self.inner.elicitation(input)
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<Marker>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        push(&self.log.started, "ask".to_owned());
        push(&self.log.ran, json!({ "name": "ask" }));
        self.inner.execute(input, ctx)
    }
}

pub fn logged_ask(log: &Log) -> Arc<dyn Tool<Marker>> {
    Arc::new(LoggedAsk { inner: ask_tool(AskToolOptions::default()), log: log.clone() })
}

/// An end tool `answer` that returns its input.
struct AnswerTool;

impl Tool<Marker> for AnswerTool {
    fn spec(&self) -> ToolSpec {
        let input_schema = Map::from_iter([("type".to_owned(), json!("object"))]);
        let (name, description) = ("answer".to_owned(), "Gives the answer.".to_owned());
        ToolSpec { name, description, input_schema }
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext<Marker>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        done(input.into())
    }
}

/// The tool results a model received, by call id: `{ kind, output }`.
pub fn tool_result_seen(model: &FakeModel, call_id: &str) -> Value {
    let requests = model.requests();
    let messages = requests.iter().flat_map(|request| request.messages.iter());
    let messages: Vec<Value> = messages.map(|message| json!(message)).collect();
    let results = messages.iter().filter(|message| message["role"] == "tool");
    let mut parts = results.flat_map(|message| message["content"].as_array().into_iter().flatten());
    let part = parts.find(|part| part["callId"] == call_id).expect("a tool result");
    json!({ "kind": part["kind"], "output": part["output"] })
}

// --- Hooks ---

/// An `actor` hook that reads the `x-actor` header, else answers 401.
pub fn header_actor() -> ActorFn {
    Arc::new(|request| {
        done(match request.headers.iter().find(|(name, _)| name == "x-actor") {
            Some((_, actor)) => actor.clone().into(),
            None => respond(401, "").into(),
        })
    })
}

/// A `can_answer` hook from a plain rule.
pub fn rule(
    allows: impl Fn(&str, &ApprovalRecord, &ApprovalAnswer) -> bool + Send + Sync + 'static,
) -> CanAnswerFn {
    Arc::new(move |actor, record, answer| done(allows(&actor, &record, &answer)))
}

/// A `can_answer` hook that allows the editor.
pub fn editor_only() -> CanAnswerFn {
    rule(|actor, _, _| actor == "editor")
}

/// An `assign` hook that asks the editor, for a day.
pub fn to_editor() -> AssignFn {
    Arc::new(|_, _| done(RecordOptions::new(["editor"], DAY)))
}

/// Approvals over `desk`, with the hooks above.
pub fn approvals(desk: Arc<dyn AguiDesk>) -> AguiApprovals {
    let mut approvals = AguiApprovals::new(desk);
    approvals.actor = Some(header_actor());
    approvals.can_answer = Some(editor_only());
    approvals.assign = Some(to_editor());
    approvals
}

/// A desk that records each answer, claim and release it is asked, and can refuse an answer.
pub struct DeskDouble {
    pub desk: Arc<ApprovalDesk>,
    pub calls: Seen<&'static str>,
    /// Given by `answer` in place of the desk's outcome.
    pub outcome: Arc<Mutex<Option<AnswerOutcome>>>,
    /// What `answer` waits for once the desk wrote it, if anything.
    pub written: Option<AbortSignal>,
}

impl DeskDouble {
    pub fn new(desk: Arc<ApprovalDesk>) -> Arc<Self> {
        Arc::new(Self { desk, calls: Seen::default(), outcome: Arc::default(), written: None })
    }
}

impl AguiDesk for DeskDouble {
    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        self.desk.get(request_id).boxed()
    }

    fn run_agent<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        self.desk.run_agent(run_id).boxed()
    }

    fn record<'a>(
        &'a self,
        events: &'a [AgentEvent],
        options: &'a RecordOptions,
    ) -> BoxFuture<'a, Result<Vec<ApprovalWrite>, BoxError>> {
        self.desk.record(events, options).boxed()
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        input: AnswerInput,
    ) -> BoxFuture<'a, Result<AnswerOutcome, BoxError>> {
        push(&self.calls, "answer");
        match self.outcome.lock().expect("unpoisoned").clone() {
            Some(outcome) => future::ready(Ok(outcome)).boxed(),
            None => async move {
                let outcome = self.desk.answer(request_id, input).await;
                if let Some(written) = &self.written {
                    written.fired().await;
                }
                outcome
            }
            .boxed(),
        }
    }

    fn resume_options<'a>(
        &'a self,
        run_id: &'a str,
        agent: &'a str,
    ) -> BoxFuture<'a, Result<ResumeReadiness, BoxError>> {
        push(&self.calls, "resume_options");
        self.desk.resume_options(run_id, Some(agent)).boxed()
    }

    fn release<'a>(&'a self, run_id: &'a str, version: u64) -> BoxFuture<'a, Result<(), BoxError>> {
        push(&self.calls, "release");
        self.desk.release(run_id, version).boxed()
    }

    fn queue<'a>(
        &'a self,
        assignee: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        self.desk.queue(assignee).boxed()
    }
}

/// A desk over `store` and `clock`, without durable runs.
pub fn desk_over(store: &Arc<MemoryApprovalStore>, clock: &Arc<MovableClock>) -> Arc<ApprovalDesk> {
    let options = DeskOptions::new(Arc::clone(store) as _, Arc::clone(clock) as _);
    Arc::new(create_approvals(options).expect("a desk"))
}

// --- Requests ---

/// A request to `path` with a JSON body, sent as `actor` if given.
pub fn raw(method: &str, path: &str, actor: Option<&str>, body: &Value) -> HttpRequest {
    let mut headers = vec![
        ("content-type".to_owned(), "application/json".to_owned()),
        ("accept".to_owned(), "text/event-stream".to_owned()),
    ];
    headers.extend(actor.map(|actor| ("x-actor".to_owned(), actor.to_owned())));
    let body = if body.is_null() { Vec::new() } else { body.to_string().into_bytes() };
    HttpRequest { method: method.to_owned(), url: format!("{ORIGIN}{path}"), headers, body }
}

/// A resume body, as an editor answering through a raw request sends it.
pub fn resuming(run_id: &str, entries: &[Value]) -> Value {
    json!({
        "threadId": "t1", "runId": run_id, "messages": [], "tools": [], "context": [],
        "resume": entries,
    })
}

/// A `resolved` resume entry with `payload`.
pub fn resolved(id: &str, payload: Value) -> Value {
    json!({ "interruptId": id, "status": "resolved", "payload": payload })
}

/// A `resolved` resume entry that approves.
pub fn approve(id: &str) -> Value {
    resolved(id, json!({ "answer": "approved" }))
}

/// A whole answer: a stream's events were checked one by one and as a sequence.
#[derive(Debug, Clone, PartialEq)]
pub struct Answered {
    pub status: u16,
    pub content_type: Option<String>,
    pub text: String,
    pub events: Vec<Value>,
}

impl Answered {
    /// The terminal event.
    pub fn last(&self) -> &Value {
        self.events.last().unwrap_or_else(|| panic!("no event: {} {}", self.status, self.text))
    }

    /// The ids of the interrupts the run ended with.
    pub fn interrupts(&self) -> Vec<String> {
        let listed = self.last()["outcome"]["interrupts"].as_array().cloned().unwrap_or_default();
        listed.iter().map(|interrupt| text(&interrupt["id"])).collect()
    }

    /// The lugos run id that `RUN_STARTED` carries.
    pub fn core_run_id(&self) -> String {
        text(&self.events[0]["metadata"]["lugos"]["runId"])
    }

    /// Whether the run ended with success.
    pub fn succeeded(&self) -> bool {
        self.last()["outcome"] == json!({ "type": "success" })
    }
}

pub fn text(value: &Value) -> String {
    value.as_str().unwrap_or_else(|| panic!("not a string: {value}")).to_owned()
}

/// Reads a response to its end, beside the spawned work.
pub fn read(tasks: &Tasks, response: HttpResponse) -> Answered {
    let content_type = header(&response, "content-type").map(str::to_owned);
    let (status, body) = (response.status, tasks.block_on(read_text(response.body)));
    let streamed = content_type.as_deref() == Some("text/event-stream");
    let events = if streamed { parse_frames(&body) } else { Vec::new() };
    if streamed {
        assert_eq!(status, 200);
        verify(&events);
    }
    Answered { status, content_type, text: body, events }
}

/// Sends `request` and reads its whole answer.
pub fn send(tasks: &Tasks, serve: &Serve, request: HttpRequest) -> Answered {
    let response = tasks.block_on(serve(request, AbortSignal::default()));
    read(tasks, response)
}

// --- The harness ---

/// The models of the next runs, in order.
pub type Queue = Arc<Mutex<VecDeque<Arc<dyn ModelPort>>>>;

/// The application's policies, which a test changes between requests.
pub struct Policy {
    pub actor: ActorFn,
    pub can_answer: CanAnswerFn,
    pub assign: AssignFn,
    /// The status `start` refuses a resume with, if any.
    pub refuse_resume: Option<u16>,
}

#[derive(Default)]
pub struct Setup {
    /// The approval tools; `publish` when empty, unless `extra` gives some.
    pub tools: &'static [&'static str],
    /// What an approval tool waits for, once started.
    pub wait: Option<Latch>,
    /// Also serves the agent `rival`, with tools of the same names that log to `rival_log`.
    pub rival: bool,
    /// Adds the logged `ask` tool and the `answer` end tool.
    pub ask: bool,
    /// More tools, in place of the default `publish`.
    pub extra: Vec<Arc<dyn Tool<Marker>>>,
}

/// A router serving the agent `writer`, with a memory approval store and a clock at 2200-01-01.
/// Each run takes the next model queued with `next`; the agent's own model has no script, so a run
/// without a queued model fails. The actor is the `x-actor` header, else 401.
pub struct Harness {
    pub tasks: Tasks,
    pub serve: Serve,
    pub store: Arc<MemoryApprovalStore>,
    pub desk: Arc<ApprovalDesk>,
    pub clock: Arc<MovableClock>,
    pub log: Log,
    pub rival_log: Log,
    pub policy: Arc<Mutex<Policy>>,
    /// Whether each call of `start` was for a resume.
    pub starts: Seen<bool>,
    pub queue: Queue,
}

/// An agent `name` whose own model has no script.
pub fn agent(name: &str, tools: Vec<Arc<dyn Tool<Marker>>>, end_on: Option<&str>) -> Agent<Marker> {
    agent_over(Arc::new(fake_model(Vec::new())), name, tools, end_on)
}

pub fn agent_over(
    model: Arc<FakeModel>,
    name: &str,
    tools: Vec<Arc<dyn Tool<Marker>>>,
    end_on: Option<&str>,
) -> Agent<Marker> {
    agent_with_ids(model, name, &format!("{name}-"), tools, end_on)
}

/// [`agent_over`], whose ids start with `ids`.
pub fn agent_with_ids(
    model: Arc<FakeModel>,
    name: &str,
    ids: &str,
    tools: Vec<Arc<dyn Tool<Marker>>>,
    end_on: Option<&str>,
) -> Agent<Marker> {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options.tools = tools;
    options.end_on = end_on.map(str::to_owned);
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids(ids)));
    define_agent(model, Budget::new(6), options).expect("an agent")
}

impl Harness {
    pub fn new(setup: Setup) -> Self {
        let Setup { tools, wait, rival, ask, extra } = setup;
        let tools = if tools.is_empty() && extra.is_empty() { &["publish"] } else { tools };
        let (log, rival_log) = (Log::default(), Log::default());
        let clock = MovableClock::new(FUTURE);
        let store = Arc::new(memory_approval_store());
        let desk = desk_over(&store, &clock);
        let policy = Arc::new(Mutex::new(Policy {
            actor: header_actor(),
            can_answer: editor_only(),
            assign: to_editor(),
            refuse_resume: None,
        }));
        let (starts, queue, tasks) = (Seen::default(), Queue::default(), Tasks::default());

        let (started, models, refusing) = (starts.clone(), queue.clone(), policy.clone());
        let start = move |ctx: AguiStartContext| {
            push(&started, ctx.resuming);
            let refused = refusing.lock().expect("unpoisoned").refuse_resume;
            if let Some(status) = refused.filter(|_| ctx.resuming) {
                return done(respond(status, "Slow down.").into());
            }
            let marker = if ctx.resuming { "resumed" } else { "new" };
            let mut start = AguiStart::new("Publish the summary.", marker.to_owned());
            start.model = models.lock().expect("unpoisoned").pop_front();
            done(start.into())
        };
        let mut options = AguiRouterOptions::new(start, tasks.spawn());
        let wait = wait.map(|wait| wait.signal());
        let mut writing: Vec<Arc<dyn Tool<Marker>>> =
            tools.iter().map(|name| waiting_tool(name, &log, wait.clone())).collect();
        if ask {
            writing.extend([logged_ask(&log), Arc::new(AnswerTool)]);
        }
        writing.extend(extra);
        let writer = agent("writer", writing, ask.then_some("answer"));
        options.agents.insert("writer".to_owned(), Arc::new(writer));
        if rival {
            let tools = tools.iter().map(|name| approval_tool(name, &rival_log)).collect();
            options.agents.insert("rival".to_owned(), Arc::new(agent("rival", tools, None)));
        }
        let mut approvals = AguiApprovals::new(Arc::clone(&desk) as _);
        let policies = policy.clone();
        approvals.actor = Some(Arc::new(move |request| {
            let actor = policies.lock().expect("unpoisoned").actor.clone();
            actor(request)
        }));
        let policies = policy.clone();
        approvals.can_answer = Some(Arc::new(move |actor, record, answer| {
            let can_answer = policies.lock().expect("unpoisoned").can_answer.clone();
            can_answer(actor, record, answer)
        }));
        let policies = policy.clone();
        approvals.assign = Some(Arc::new(move |events, ctx: AguiAssignContext| {
            let assign = policies.lock().expect("unpoisoned").assign.clone();
            assign(events, ctx)
        }));
        options.approvals = Some(approvals);
        let serve = agui_router(options).expect("a router");
        Self { tasks, serve, store, desk, clock, log, rival_log, policy, starts, queue }
    }

    /// Queues a scripted model for the next run and returns it.
    pub fn next(&self, script: Script) -> Arc<FakeModel> {
        let model = Arc::new(fake_model(script));
        self.queue.lock().expect("unpoisoned").push_back(model.clone());
        model
    }

    /// Forgets the models no run took.
    pub fn forget_models(&self) {
        self.queue.lock().expect("unpoisoned").clear();
    }

    pub fn set_can_answer(&self, can_answer: CanAnswerFn) {
        self.policy.lock().expect("unpoisoned").can_answer = can_answer;
    }

    pub fn set_assign(&self, assign: AssignFn) {
        self.policy.lock().expect("unpoisoned").assign = assign;
    }

    pub fn refuse_resumes(&self, status: Option<u16>) {
        self.policy.lock().expect("unpoisoned").refuse_resume = status;
    }

    pub fn send(&self, request: HttpRequest) -> Answered {
        send(&self.tasks, &self.serve, request)
    }

    /// Posts a new run as `author`.
    pub fn new_run(&self, run_id: &str) -> Answered {
        self.new_run_as("author", run_id)
    }

    pub fn new_run_as(&self, actor: &str, run_id: &str) -> Answered {
        self.send(run_request(actor, run_id))
    }

    /// Posts a resume as `editor`.
    pub fn resume(&self, entries: &[Value]) -> Answered {
        self.resume_as(Some("editor"), entries)
    }

    pub fn resume_as(&self, actor: Option<&str>, entries: &[Value]) -> Answered {
        self.send(resume_request("writer", actor, "resume-1", entries))
    }

    /// Every stored record, as the store holds it, in its JSON form.
    pub fn records(&self) -> Vec<Value> {
        let stored = serde_json::to_value(self.store.to_json()).expect("JSON");
        stored["records"].as_array().cloned().unwrap_or_default()
    }

    /// The `field` of every stored record.
    pub fn each(&self, field: &str) -> Vec<Value> {
        self.records().iter().map(|record| record[field].clone()).collect()
    }

    /// Whether each stored run is claimed.
    pub fn claimed(&self) -> Vec<bool> {
        let stored = serde_json::to_value(self.store.to_json()).expect("JSON");
        let runs = stored["runs"].as_array().cloned().unwrap_or_default();
        runs.iter().map(|run| run["claimed"] == true).collect()
    }

    /// The request id of the last record of the tool `name`.
    pub fn request_for(&self, name: &str) -> String {
        let records = self.records();
        let found = records.iter().rfind(|record| record["toolName"] == name).expect("a record");
        text(&found["requestId"])
    }

    /// The status of a request as the desk reads it now.
    pub fn status_of(&self, request_id: &str) -> Value {
        let record = futures::executor::block_on(self.desk.get(request_id)).expect("a read");
        json!(record.expect("a record").status)
    }

    /// Puts `record` in the store, as another process would.
    pub fn put(&self, record: Value) {
        let record = serde_json::from_value(record).expect("a record");
        futures::executor::block_on(self.store.put(record)).expect("stored");
    }
}

/// A new-run request for `writer` as `actor`.
pub fn run_request(actor: &str, run_id: &str) -> HttpRequest {
    raw("POST", "/agents/writer/runs", Some(actor), &super::run_body(run_id))
}

/// A resume request for `agent` as `actor`.
pub fn resume_request(
    agent: &str,
    actor: Option<&str>,
    run_id: &str,
    entries: &[Value],
) -> HttpRequest {
    raw("POST", &format!("/agents/{agent}/runs"), actor, &resuming(run_id, entries))
}
