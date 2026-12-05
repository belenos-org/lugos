// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The kill-point harness (ADR 0008, section 11), as the reference's `test/support/kill-points.ts`:
//! a JSON database shared by processes, the scenario's ports, and a boundary before and after
//! every port call where a process can be killed (the call never settles) or paused (it waits for
//! `wake`). A process's runs are driven on a `LocalPool` that the test runs until it stalls: a
//! killed process stalls for good, a paused one until it is woken.

use super::from_json;
use futures::channel::oneshot;
use futures::executor::LocalPool;
use futures::future::{self, BoxFuture, Shared};
use futures::stream::{self, BoxStream};
use futures::task::LocalSpawnExt;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Acquired, Agent, AgentEvent, AgentOptions, ApprovalRecord, ApprovalStore, ApprovalUpdate,
    ApprovalWrite, BoxError, Budget, CheckpointPoint, Clock, ConversationExchange,
    ConversationStore, Created, Decision, Effect, IdGen, JournalEntry, Lease, Message, Middleware,
    ModelPort, ModelRequest, ModelStreamPart, RecordLease, RunClaim, RunHandle, RunRecord,
    RunStatus, RunStore, RunWrite, Save, SavePort, SerializedRunState, StoredRun, Tool,
    ToolContext, ToolOutput, ToolSpec, Written, define_agent,
};
use lugos_hitl::{MemoryApprovalStore, MemoryApprovalStoreJson};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

pub const AGENT: &str = "publisher";
pub const INPUT: &str = "Publish the review and notify the subscribers.";
pub const THREAD: &str = "thread-1";
pub const ANSWER: &str = "Published and notified.";

fn held<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().expect("unpoisoned")
}

/// One side of one port call: before it reaches the port, or after it answered. `port` is
/// `model`, a hook name, `execute:<tool>`, `save:<point>` or `<store>.<method>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Boundary {
    pub side: &'static str,
    pub command: &'static str,
    pub port: String,
}

/// Kills (the call never settles) or pauses (it waits for `wake`) a process at boundary `at`.
#[derive(Debug, Clone, Copy)]
pub enum Stop {
    Kill(usize),
    Pause(usize),
}

/// Everything the processes share, as JSON text only: run records by run id, the approval
/// store's JSON form, and conversations by id. Each store call reads, decides and writes under
/// its lock, without awaiting.
#[derive(Default)]
pub struct Database {
    pub runs: Mutex<BTreeMap<String, String>>,
    pub approvals: Mutex<String>,
    pub conversations: Mutex<BTreeMap<String, String>>,
}

/// The world outside the processes: what the model was asked and what the tools did.
#[derive(Default)]
pub struct World {
    pub requests: Mutex<Vec<ModelRequest>>,
    /// The idempotency key of each `publish` execution, in order.
    pub published: Mutex<Vec<String>>,
    /// The fake service behind `notify`: every key it was sent, and one effect per key.
    pub sent: Mutex<Vec<String>>,
    pub effects: Mutex<BTreeSet<String>>,
}

impl World {
    pub fn published(&self) -> Vec<String> {
        held(&self.published).clone()
    }

    pub fn effects(&self) -> Vec<String> {
        held(&self.effects).iter().cloned().collect()
    }

    /// Whether a request sent to the model holds `text` in its messages' JSON.
    pub fn model_saw(&self, text: &str) -> bool {
        held(&self.requests)
            .iter()
            .any(|request| serde_json::to_string(&request.messages).expect("JSON").contains(text))
    }
}

pub fn json_database() -> Arc<Database> {
    let empty = serde_json::to_string(&MemoryApprovalStoreJson::default()).expect("JSON");
    Arc::new(Database { approvals: Mutex::new(empty), ..Database::default() })
}

/// The run record the database holds, as its JSON value.
pub fn read_record(db: &Database, run_id: &str) -> Option<Value> {
    held(&db.runs).get(run_id).map(|text| serde_json::from_str(text).expect("JSON"))
}

/// The record's text, as the database holds it.
pub fn record_text(db: &Database, run_id: &str) -> Option<String> {
    held(&db.runs).get(run_id).cloned()
}

/// A run store over the database's text: each method reads, decides and writes in one turn.
struct JsonRunStore(Arc<Database>);

impl JsonRunStore {
    fn read(&self, run_id: &str) -> Option<RunRecord> {
        held(&self.0.runs).get(run_id).map(|text| serde_json::from_str(text).expect("JSON"))
    }

    fn keep(&self, record: &RunRecord) {
        let text = serde_json::to_string(record).expect("JSON");
        held(&self.0.runs).insert(record.run_id.clone(), text);
    }

    fn create(&self, record: RunRecord) -> Created {
        if self.read(&record.run_id).is_some() {
            return Created::Conflict;
        }
        self.keep(&record);
        Created::Ok
    }

    fn acquire(&self, run_id: &str, version: u64, lease: RecordLease, now: u64) -> Acquired {
        let Some(mut record) = self.read(run_id) else { return Acquired::Missing };
        let free = record.lease.as_ref().is_none_or(|held| held.expires_at <= now);
        if record.version != version || record.status == RunStatus::Ended || !free {
            return Acquired::Conflict(record);
        }
        record.version = version + 1;
        record.lease = Some(lease);
        record.status = RunStatus::Running;
        self.keep(&record);
        Acquired::Ok(record)
    }

    fn write(&self, run_id: &str, lease: Lease, update: RunWrite) -> Written {
        let Some(mut record) = self.read(run_id) else { return Written::Lost };
        let owned = record.lease.as_ref().is_some_and(|held| held.owner == lease.owner);
        if record.status == RunStatus::Ended || !owned || record.version != lease.version {
            return Written::Lost;
        }
        let RunWrite { state, status, end, entry, expires_at, .. } = update;
        record.state = state.unwrap_or(record.state);
        record.status = status.unwrap_or(record.status);
        record.end = end.or(record.end);
        if let Some(entry) = entry {
            match record.journal.iter_mut().find(|each| each.key == entry.key) {
                Some(each) => *each = entry,
                None => record.journal.push(entry),
            }
        }
        record.lease = expires_at.map(|expires_at| RecordLease { owner: lease.owner, expires_at });
        self.keep(&record);
        Written::Ok
    }
}

/// An approval store that reads the database's text at each call and writes it back.
struct JsonApprovalStore(Arc<Database>);

impl JsonApprovalStore {
    fn using<T>(
        &self,
        work: impl FnOnce(&MemoryApprovalStore) -> BoxFuture<'_, Result<T, BoxError>>,
    ) -> Result<T, BoxError> {
        let mut text = held(&self.0.approvals);
        let store = MemoryApprovalStore::from_json(serde_json::from_str(&text)?);
        // The memory store answers at once: no call awaits under the lock.
        let value = work(&store).now_or_never().expect("the memory store answers at once")?;
        *text = serde_json::to_string(&store.to_json())?;
        Ok(value)
    }
}

/// A conversation store over the database's text, keeping one exchange per run id.
struct JsonConversationStore(Arc<Database>);

impl JsonConversationStore {
    fn read(&self, id: &str) -> Vec<ConversationExchange> {
        held(&self.0.conversations)
            .get(id)
            .map_or_else(Vec::new, |text| serde_json::from_str(text).expect("JSON"))
    }

    fn append(&self, id: &str, exchange: ConversationExchange) {
        let mut stored = self.read(id);
        if stored.iter().any(|each| each.run_id == exchange.run_id) {
            return;
        }
        stored.push(exchange);
        let text = serde_json::to_string(&stored).expect("JSON");
        held(&self.0.conversations).insert(id.to_owned(), text);
    }
}

/// The run ids of the conversation's exchanges, in order.
pub fn exchanges_of(db: &Database) -> Vec<String> {
    let text = held(&db.conversations).get(THREAD).cloned().unwrap_or_else(|| "[]".to_owned());
    let exchanges: Vec<ConversationExchange> = serde_json::from_str(&text).expect("JSON");
    exchanges.into_iter().map(|exchange| exchange.run_id).collect()
}

/// The run ids of the approval records the database holds.
pub fn recorded_runs(db: &Database) -> Vec<String> {
    let json: MemoryApprovalStoreJson = serde_json::from_str(&held(&db.approvals)).expect("JSON");
    json.records.into_iter().map(|entry| entry.record.run_id).collect()
}

/// The scenario's replies: step 1 calls the three tools in one batch, step 2 answers.
fn reply_to(request: &ModelRequest) -> Vec<ModelStreamPart> {
    let usage = json!({ "inputTokens": 10, "outputTokens": 5 });
    if matches!(request.messages.last(), Some(Message::Tool { .. })) {
        return from_json(json!([
            { "type": "text-delta", "delta": ANSWER },
            { "type": "finish", "finishReason": { "unified": "stop" }, "usage": usage },
        ]));
    }
    from_json(json!([
        { "type": "tool-call", "callId": "c-search", "name": "search", "input": "{\"q\":\"review\"}" },
        { "type": "tool-call", "callId": "c-publish", "name": "publish", "input": "{\"id\":\"review-1\"}" },
        { "type": "tool-call", "callId": "c-notify", "name": "notify", "input": "{\"list\":\"subscribers\"}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": usage },
    ]))
}

/// What a process's boundaries share: the boundaries crossed, its stop, and its latch.
struct Crossing {
    boundaries: Mutex<Vec<Boundary>>,
    stop: Option<Stop>,
    halted: AtomicBool,
    wake: Mutex<Option<oneshot::Sender<()>>>,
    latch: Shared<oneshot::Receiver<()>>,
}

impl Crossing {
    /// Records the boundary; at or past the stop, never settles (kill) or waits for `wake`.
    fn cross(self: &Arc<Self>, boundary: Boundary) -> BoxFuture<'static, ()> {
        let count = {
            let mut boundaries = held(&self.boundaries);
            boundaries.push(boundary);
            boundaries.len()
        };
        match self.stop {
            Some(Stop::Kill(at) | Stop::Pause(at)) if count == at => {
                self.halted.store(true, Ordering::SeqCst);
            }
            _ => {}
        }
        match self.stop {
            Some(Stop::Kill(at)) if count >= at => future::pending().boxed(),
            Some(Stop::Pause(at)) if count >= at => self.latch.clone().map(|_| ()).boxed(),
            _ => future::ready(()).boxed(),
        }
    }

    /// `call` between its two boundaries.
    fn around<T: Send + 'static>(
        self: &Arc<Self>,
        command: &'static str,
        port: String,
        call: impl FnOnce() -> T + Send + 'static,
    ) -> BoxFuture<'static, T> {
        let crossing = Arc::clone(self);
        async move {
            let boundary = |side| Boundary { side, command, port: port.clone() };
            crossing.cross(boundary("before")).await;
            let value = call();
            crossing.cross(boundary("after")).await;
            value
        }
        .boxed()
    }
}

/// One process: its boundaries, and the ports it reaches through them.
#[derive(Clone)]
pub struct Process {
    crossing: Arc<Crossing>,
    db: Arc<Database>,
    world: Arc<World>,
}

/// Starts a process over the database and the world, stopped at `stop` when given.
pub fn start_process(db: &Arc<Database>, world: &Arc<World>, stop: Option<Stop>) -> Process {
    let (wake, latch) = oneshot::channel();
    let crossing = Crossing {
        boundaries: Mutex::default(),
        stop,
        halted: AtomicBool::new(false),
        wake: Mutex::new(Some(wake)),
        latch: latch.shared(),
    };
    Process { crossing: Arc::new(crossing), db: Arc::clone(db), world: Arc::clone(world) }
}

impl Process {
    pub fn boundaries(&self) -> Vec<Boundary> {
        held(&self.crossing.boundaries).clone()
    }

    /// Whether the process reached its stop boundary.
    pub fn halted(&self) -> bool {
        self.crossing.halted.load(Ordering::SeqCst)
    }

    /// Opens a paused process's latch: the paused call and every later one continue.
    pub fn wake(&self) {
        if let Some(wake) = held(&self.crossing.wake).take() {
            let _ = wake.send(());
        }
    }

    fn store<T: Send + 'static>(
        &self,
        port: &str,
        call: impl FnOnce() -> T + Send + 'static,
    ) -> BoxFuture<'static, Result<T, BoxError>> {
        self.crossing.around("store", port.to_owned(), call).map(Ok).boxed()
    }

    pub fn runs(&self) -> Arc<dyn RunStore> {
        Arc::new(self.clone())
    }

    pub fn approvals(&self) -> Arc<dyn ApprovalStore> {
        Arc::new(Approvals(self.clone()))
    }

    pub fn conversations(&self) -> Arc<dyn ConversationStore> {
        Arc::new(Conversations(self.clone()))
    }

    /// Wraps a save port, so that each save has its two boundaries.
    pub fn durable(&self, port: Arc<dyn SavePort>) -> Arc<dyn SavePort> {
        Arc::new(Durable { process: self.clone(), port })
    }

    fn tools(&self, publish_needs_approval: bool) -> Vec<Arc<dyn Tool>> {
        let tool = |name, effect, needs_approval| -> Arc<dyn Tool> {
            Arc::new(ScenarioTool { process: self.clone(), name, effect, needs_approval })
        };
        vec![
            tool("search", Effect::Read, false),
            tool("publish", Effect::Write, publish_needs_approval),
            tool("notify", Effect::External, false),
        ]
    }

    fn middleware(&self) -> Middleware {
        let hook = |name: &'static str| {
            let crossing = Arc::clone(&self.crossing);
            move || crossing.around("consult", name.to_owned(), || Ok(Decision::Proceed))
        };
        let mut middleware = Middleware::default();
        let before_model = hook("beforeModel");
        middleware.before_model = Some(Arc::new(move |_| before_model()));
        let after_model = hook("afterModel");
        middleware.after_model = Some(Arc::new(move |_, _| after_model()));
        let before_tool = hook("beforeTool");
        middleware.before_tool = Some(Arc::new(move |_, _| before_tool()));
        let after_tool = hook("afterTool");
        middleware.after_tool = Some(Arc::new(move |_, _, _| after_tool()));
        middleware
    }
}

impl ModelPort for Process {
    fn id(&self) -> &str {
        "test:publisher"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let world = Arc::clone(&self.world);
        let parts = self.crossing.around("call-model", "model".to_owned(), move || {
            let parts = reply_to(&request);
            held(&world.requests).push(request);
            parts
        });
        parts.map(stream::iter).flatten_stream().boxed()
    }
}

impl RunStore for Process {
    fn create(&self, record: RunRecord) -> BoxFuture<'_, Result<Created, BoxError>> {
        let db = Arc::clone(&self.db);
        self.store("runs.create", move || JsonRunStore(db).create(record))
    }

    fn load<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<RunRecord>, BoxError>> {
        let (db, run_id) = (Arc::clone(&self.db), run_id.to_owned());
        self.store("runs.load", move || JsonRunStore(db).read(&run_id))
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
    ) -> BoxFuture<'a, Result<Acquired, BoxError>> {
        let (db, run_id) = (Arc::clone(&self.db), run_id.to_owned());
        self.store("runs.acquire", move || JsonRunStore(db).acquire(&run_id, version, lease, now))
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
    ) -> BoxFuture<'a, Result<Written, BoxError>> {
        let (db, run_id) = (Arc::clone(&self.db), run_id.to_owned());
        self.store("runs.write", move || JsonRunStore(db).write(&run_id, lease, update))
    }
}

struct Approvals(Process);

impl Approvals {
    fn call<T: Send + 'static>(
        &self,
        port: &str,
        work: impl FnOnce(&MemoryApprovalStore) -> BoxFuture<'_, Result<T, BoxError>> + Send + 'static,
    ) -> BoxFuture<'static, Result<T, BoxError>> {
        let db = Arc::clone(&self.0.db);
        self.0
            .store(port, move || JsonApprovalStore(db).using(work))
            .map(|result| result.and_then(|inner| inner))
            .boxed()
    }
}

impl ApprovalStore for Approvals {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        let run_id = run_id.to_owned();
        self.call("approvals.saveRun", move |store| {
            async move { store.save_run(&run_id, state).await }.boxed()
        })
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<StoredRun>, BoxError>> {
        let run_id = run_id.to_owned();
        self.call("approvals.loadRun", move |store| {
            async move { store.load_run(&run_id).await }.boxed()
        })
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
    ) -> BoxFuture<'a, Result<RunClaim, BoxError>> {
        let run_id = run_id.to_owned();
        self.call("approvals.claimRun", move |store| {
            async move { store.claim_run(&run_id, version).await }.boxed()
        })
    }

    fn put(&self, record: ApprovalRecord) -> BoxFuture<'_, Result<ApprovalWrite, BoxError>> {
        self.call("approvals.put", move |store| store.put(record))
    }

    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        let request_id = request_id.to_owned();
        self.call("approvals.get", move |store| async move { store.get(&request_id).await }.boxed())
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
    ) -> BoxFuture<'a, Result<Option<ApprovalWrite>, BoxError>> {
        let request_id = request_id.to_owned();
        self.call("approvals.answer", move |store| {
            async move { store.answer(&request_id, version, update).await }.boxed()
        })
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        let assignee = assignee.map(str::to_owned);
        self.call("approvals.pendingFor", move |store| {
            async move { store.pending_for(assignee.as_deref()).await }.boxed()
        })
    }

    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        let run_id = run_id.to_owned();
        self.call("approvals.forRun", move |store| {
            async move { store.for_run(&run_id).await }.boxed()
        })
    }
}

struct Conversations(Process);

impl ConversationStore for Conversations {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        let (db, id) = (Arc::clone(&self.0.db), conversation_id.to_owned());
        let load = move || {
            let stored = JsonConversationStore(db).read(&id);
            Ok(stored[stored.len().saturating_sub(last)..].to_vec())
        };
        self.0.crossing.around("load-conversation", "conversations.load".to_owned(), load)
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        let (db, id) = (Arc::clone(&self.0.db), conversation_id.to_owned());
        let append = move || {
            JsonConversationStore(db).append(&id, exchange);
            Ok(())
        };
        self.0.crossing.around("append-conversation", "conversations.append".to_owned(), append)
    }
}

struct Durable {
    process: Process,
    port: Arc<dyn SavePort>,
}

/// The save point a save writes, as the reference names it.
fn point_of(save: &Save) -> &'static str {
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

impl SavePort for Durable {
    fn journal(&self) -> &[JournalEntry] {
        self.port.journal()
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        let crossing = Arc::clone(&self.process.crossing);
        let port = format!("save:{}", point_of(&save));
        async move {
            let boundary = |side| Boundary { side, command: "save", port: port.clone() };
            crossing.cross(boundary("before")).await;
            let written = self.port.save(save).await;
            crossing.cross(boundary("after")).await;
            written
        }
        .boxed()
    }
}

struct ScenarioTool {
    process: Process,
    name: &'static str,
    effect: Effect,
    needs_approval: bool,
}

impl Tool for ScenarioTool {
    fn spec(&self) -> ToolSpec {
        let description = match self.name {
            "search" => "Searches the reviews.",
            "publish" => "Publishes a review.",
            _ => "Notifies the subscribers.",
        };
        from_json(json!({
            "name": self.name, "description": description, "inputSchema": { "type": "object" },
        }))
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn idempotent(&self) -> bool {
        self.name == "notify"
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(self.needs_approval)).boxed()
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let world = Arc::clone(&self.process.world);
        let name = self.name;
        let execute = move || {
            let key = ctx.idempotency_key;
            let output = match name {
                "search" => "three reviews",
                "publish" => {
                    held(&world.published).push(key);
                    "published"
                }
                _ => {
                    held(&world.sent).push(key.clone());
                    held(&world.effects).insert(key);
                    "notified"
                }
            };
            Ok(ToolOutput::Value(json!(output)))
        };
        self.process.crossing.around("run-tools", format!("execute:{name}"), execute)
    }
}

/// The scenario's agent in a process: `maxSteps: 3`, the proceeding middleware, the tools.
pub fn scenario_agent(
    process: &Process,
    clock: Arc<dyn Clock>,
    ids: Arc<dyn IdGen>,
    publish_needs_approval: bool,
) -> Agent {
    let mut options = AgentOptions::default();
    options.name = AGENT.to_owned();
    options.tools = process.tools(publish_needs_approval);
    options.middleware = vec![process.middleware()];
    options.clock = Some(clock);
    options.ids = Some(ids);
    define_agent(Arc::new(process.clone()), Budget::new(3), options).expect("a valid agent")
}

/// An execution: its events as they come, and whether its stream ended.
#[derive(Clone, Default)]
pub struct Execution {
    events: Arc<Mutex<Vec<AgentEvent>>>,
    done: Arc<AtomicBool>,
}

impl Execution {
    pub fn events(&self) -> Vec<AgentEvent> {
        held(&self.events).clone()
    }

    /// Whether the run's stream ended; never for a killed process.
    pub fn done(&self) -> bool {
        self.done.load(Ordering::SeqCst)
    }
}

/// Where processes run in the background: a pool the test runs until it stalls.
#[derive(Default)]
pub struct Background(Mutex<LocalPool>);

impl Background {
    /// Consumes a run in the background: `events` fills as events come.
    pub fn consume(&self, mut run: RunHandle) -> Execution {
        let execution = Execution::default();
        let seen = execution.clone();
        let pool = held(&self.0);
        pool.spawner()
            .spawn_local(async move {
                while let Some(event) = run.next().await {
                    held(&seen.events).push(event);
                }
                seen.done.store(true, Ordering::SeqCst);
            })
            .expect("spawned");
        execution
    }

    /// Runs `work` in the background; the flag tells whether it finished.
    pub fn spawn(&self, work: impl Future<Output = ()> + 'static) -> Arc<AtomicBool> {
        let finished = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&finished);
        let pool = held(&self.0);
        pool.spawner()
            .spawn_local(async move {
                work.await;
                flag.store(true, Ordering::SeqCst);
            })
            .expect("spawned");
        finished
    }

    /// Runs every background process until none can go further.
    pub fn run_until_stalled(&self) {
        held(&self.0).run_until_stalled();
    }
}

/// The sum of the `usage` events of every execution, `estimated` when any was.
pub fn summed_usage(executions: &[Execution]) -> (u64, u64, bool) {
    let mut sum = (0, 0, false);
    for event in executions.iter().flat_map(Execution::events) {
        if let AgentEvent::Usage { usage } = event {
            sum =
                (sum.0 + usage.input_tokens, sum.1 + usage.output_tokens, sum.2 || usage.estimated);
        }
    }
    sum
}

/// The outcome an execution's terminal event gives: its stop reason and output, or its error.
pub fn outcome_of(events: &[AgentEvent]) -> Value {
    match events.last() {
        Some(AgentEvent::RunFinished { stop_reason, output }) => match output {
            Some(output) => json!({ "stopReason": stop_reason, "output": output }),
            None => json!({ "stopReason": stop_reason }),
        },
        Some(AgentEvent::RunError { error }) => json!({ "error": error }),
        _ => Value::Null,
    }
}
