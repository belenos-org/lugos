// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The runs and stores the governance tests share, as the reference's `test/support/runs.ts`: a
//! clock the tests move, `write` tools that need approval, scripted agents, recording sinks, and
//! `lugos-testing`'s memory conversation store seen through this crate's conversation shape.
#![allow(dead_code, clippy::missing_panics_doc)]

pub mod bridge;
pub mod keys;
pub mod recovered;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, BoxError, Budget, Clock, ConversationExchange,
    ConversationStore, Decision, Effect, Middleware, ModelStreamPart, SerializedRunState, Tool,
    ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_governance::{AuditEntry, AuditOptions, ManagedConversationStoreShape};
use lugos_hitl::{Deleted, LifecycleShape, ListQueryShape, Page, PruneQueryShape, ScopeShape};
use lugos_testing::{
    FixedClock, MemoryConversationStore, fake_model, fixed_clock,
    managed_memory_conversation_store, sequential_ids,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

pub const DAY: u64 = 86_400_000;
pub const LEASE_MS: u64 = 1_000;

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

/// Reads `value` as `T`, panicking on a malformed test value.
pub fn from_json<T: DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).expect("a well-formed test value")
}

/// `value` read as another type of the same JSON form.
pub fn cross<T: Serialize, U: DeserializeOwned>(value: &T) -> U {
    from_json(serde_json::to_value(value).expect("JSON"))
}

/// A clock that reads the time the test sets.
#[derive(Debug, Default)]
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

pub fn fixed(time: u64) -> Arc<FixedClock> {
    Arc::new(fixed_clock(time, 0))
}

/// The entries a recording sink kept.
pub type Entries = Arc<Mutex<Vec<AuditEntry>>>;

pub fn entries(kept: &Entries) -> Vec<AuditEntry> {
    kept.lock().expect("unpoisoned").clone()
}

pub fn clear(kept: &Entries) {
    kept.lock().expect("unpoisoned").clear();
}

/// Options whose sink keeps each entry, or fails with `sink down` for those `refuse` picks.
pub fn recording(
    clock: Arc<dyn Clock>,
    refuse: impl Fn(&AuditEntry) -> bool + Send + Sync + 'static,
) -> (AuditOptions, Entries) {
    let kept = Entries::default();
    let held = Arc::clone(&kept);
    let sink = move |entry: AuditEntry| -> BoxFuture<'static, Result<(), BoxError>> {
        let outcome = if refuse(&entry) {
            Err(BoxError::from("sink down"))
        } else {
            held.lock().expect("unpoisoned").push(entry);
            Ok(())
        };
        future::ready(outcome).boxed()
    };
    (AuditOptions::new(sink, clock), kept)
}

/// Options whose sink keeps every entry.
pub fn keeping(clock: Arc<dyn Clock>) -> (AuditOptions, Entries) {
    recording(clock, |_| false)
}

/// A tool that records each input it executes with; `write` and needing approval unless
/// `approval` is false.
pub struct WriteTool {
    pub name: String,
    pub approval: bool,
    pub executed: Arc<Mutex<Vec<Value>>>,
}

impl Tool for WriteTool {
    fn spec(&self) -> ToolSpec {
        from_json(json!({
            "name": self.name, "description": format!("Runs {}.", self.name),
            "inputSchema": { "type": "object" },
        }))
    }

    fn effect(&self) -> Effect {
        Effect::Write
    }

    fn needs_approval<'a>(&'a self, _: &'a Value, _: &'a ToolContext) -> Out<'a, bool> {
        future::ready(Ok(self.approval)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.executed.lock().expect("unpoisoned").push(input);
        future::ready(Ok(ToolOutput::Value(json!(format!("{} done", self.name))))).boxed()
    }
}

pub fn write_tool(name: &str) -> Arc<dyn Tool> {
    Arc::new(WriteTool { name: name.to_owned(), approval: true, executed: Arc::default() })
}

/// A tool the hook denies: it needs no approval.
pub fn wipe() -> Arc<dyn Tool> {
    Arc::new(WriteTool { name: "wipe".to_owned(), approval: false, executed: Arc::default() })
}

/// A model reply that calls each tool of `names` once, with `input`.
pub fn call_turn(names: &[&str], input: &str) -> Vec<ModelStreamPart> {
    let mut parts: Vec<Value> = names
        .iter()
        .enumerate()
        .map(|(index, name)| {
            json!({ "type": "tool-call", "callId": format!("call-{}", index + 1), "name": name, "input": input })
        })
        .collect();
    parts.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } }));
    from_json(Value::Array(parts))
}

/// A model reply that ends the run with `text`.
pub fn text_turn(text: &str) -> Vec<ModelStreamPart> {
    from_json(json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))
}

/// A `before_tool` hook that denies every call of `wipe`, with `reason`.
pub fn deny_wipe(reason: &str) -> Middleware {
    let reason = reason.to_owned();
    let mut middleware = Middleware::default();
    middleware.before_tool = Some(Arc::new(move |_, call| {
        let decision = if call.name == "wipe" {
            Decision::Deny { reason: reason.clone() }
        } else {
            Decision::Proceed
        };
        future::ready(Ok(decision)).boxed()
    }));
    middleware
}

/// An agent named `assistant` over `tools`, following `script`, with ids `<prefix>1`, ...
pub fn scripted(
    tools: Vec<Arc<dyn Tool>>,
    script: Vec<Vec<ModelStreamPart>>,
    clock: Arc<dyn Clock>,
    prefix: &str,
    middleware: Vec<Middleware>,
) -> Agent {
    let mut options = AgentOptions::default();
    options.name = "assistant".to_owned();
    options.tools = tools;
    options.middleware = middleware;
    options.clock = Some(clock);
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    define_agent(Arc::new(fake_model(script)), Budget::new(4), options).expect("a valid agent")
}

/// Every event of a stream.
pub fn collect<S: futures::Stream<Item = AgentEvent> + Unpin>(stream: S) -> Vec<AgentEvent> {
    block_on(stream.collect())
}

/// The interrupt events among `events`.
pub fn interrupts(events: &[AgentEvent]) -> Vec<AgentEvent> {
    events.iter().filter(|event| matches!(event, AgentEvent::Interrupt { .. })).cloned().collect()
}

/// The request id and the state of an interrupt event.
pub fn asked(event: &AgentEvent) -> (String, SerializedRunState) {
    match event {
        AgentEvent::Interrupt { request, state } => (request.request_id.clone(), (**state).clone()),
        _ => panic!("not an interrupt"),
    }
}

/// `lugos-testing`'s managed memory conversation store with this crate's shape.
pub struct Conversations(pub MemoryConversationStore);

pub fn conversations(clock: Arc<dyn Clock>) -> Arc<Conversations> {
    Arc::new(Conversations(managed_memory_conversation_store(clock)))
}

impl LifecycleShape for Conversations {
    fn delete<'a>(&'a self, id: &'a str, scope: &'a ScopeShape) -> Out<'a, Deleted> {
        let scope: lugos_testing::ScopeShape = cross(scope);
        async move {
            Ok(match lugos_testing::LifecycleShape::delete(&self.0, id, &scope).await? {
                lugos_testing::Deleted::Ok => Deleted::Ok,
                lugos_testing::Deleted::Missing => Deleted::Missing,
            })
        }
        .boxed()
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<String>> {
        let (query, scope): (lugos_testing::PruneQueryShape, lugos_testing::ScopeShape) =
            (cross(query), cross(scope));
        async move { lugos_testing::LifecycleShape::prune(&self.0, &query, &scope).await }.boxed()
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape, scope: &'a ScopeShape) -> Out<'a, Page> {
        let (query, scope): (lugos_testing::ListQueryShape, lugos_testing::ScopeShape) =
            (cross(query), cross(scope));
        async move { Ok(cross(&lugos_testing::LifecycleShape::list(&self.0, &query, &scope).await?)) }
            .boxed()
    }
}

impl ManagedConversationStoreShape for Conversations {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<ConversationExchange>> {
        let scope: lugos_testing::ScopeShape = cross(scope);
        async move {
            lugos_testing::ManagedConversationStoreShape::load(
                &self.0,
                conversation_id,
                last,
                &scope,
            )
            .await
        }
        .boxed()
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
        scope: &'a ScopeShape,
    ) -> Out<'a, ()> {
        let scope: lugos_testing::ScopeShape = cross(scope);
        async move {
            lugos_testing::ManagedConversationStoreShape::append(
                &self.0,
                conversation_id,
                exchange,
                &scope,
            )
            .await
        }
        .boxed()
    }
}

impl ConversationStore for Conversations {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
    ) -> Out<'a, Vec<ConversationExchange>> {
        ConversationStore::load(&self.0, conversation_id, last)
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
    ) -> Out<'a, ()> {
        ConversationStore::append(&self.0, conversation_id, exchange)
    }
}

/// An exchange of `run_id` with `input` and `output`.
pub fn exchange(run_id: &str, input: &str, output: &str) -> ConversationExchange {
    from_json(json!({ "runId": run_id, "input": input, "output": output }))
}

/// The JSON of an entry, as the sink's line.
pub fn line(entry: &AuditEntry) -> String {
    serde_json::to_string(entry).expect("JSON")
}

/// The JSON value of an entry.
pub fn value(entry: &AuditEntry) -> Value {
    serde_json::to_value(entry).expect("JSON")
}

/// Managed memory stores and a durable desk over them.
pub struct World {
    pub runs: Arc<lugos_hitl::MemoryRunStore>,
    pub approvals: Arc<lugos_hitl::MemoryApprovalStore>,
    pub desk: Arc<lugos_hitl::ApprovalDesk>,
}

/// A durable desk over managed memory stores on `clock`, leases `lease-N` of `LEASE_MS`.
pub fn desk_world(clock: Arc<dyn Clock>) -> World {
    let runs = Arc::new(lugos_hitl::managed_memory_run_store(Arc::clone(&clock)));
    let approvals = Arc::new(lugos_hitl::managed_memory_approval_store(Arc::clone(&clock)));
    let mut options = lugos_hitl::DeskOptions::new(approvals.clone(), clock);
    options.runs = Some(lugos_hitl::DurableRuns {
        store: runs.clone(),
        ids: Arc::new(sequential_ids("lease-")),
        lease_ms: LEASE_MS,
    });
    let desk = Arc::new(lugos_hitl::create_approvals(options).expect("a desk"));
    World { runs, approvals, desk }
}

/// A model that records, at its first model call, how many entries `kept` held.
pub struct PullRecorder {
    pub inner: lugos_testing::FakeModel,
    pub kept: Entries,
    pub pulls: Arc<Mutex<Vec<usize>>>,
}

impl lugos_core::ModelPort for PullRecorder {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn stream(
        &self,
        request: lugos_core::ModelRequest,
    ) -> futures::stream::BoxStream<'static, ModelStreamPart> {
        let mut pulls = self.pulls.lock().expect("unpoisoned");
        if pulls.is_empty() {
            pulls.push(self.kept.lock().expect("unpoisoned").len());
        }
        self.inner.stream(request)
    }
}

/// An agent like `scripted` on a model recording the first pull in `pulls`.
pub fn recorded_agent(
    tools: Vec<Arc<dyn Tool>>,
    script: Vec<Vec<ModelStreamPart>>,
    clock: Arc<dyn Clock>,
    prefix: &str,
    kept: &Entries,
    pulls: &Arc<Mutex<Vec<usize>>>,
) -> Agent {
    let model = PullRecorder {
        inner: fake_model(script),
        kept: Arc::clone(kept),
        pulls: Arc::clone(pulls),
    };
    let mut options = AgentOptions::default();
    options.name = "assistant".to_owned();
    options.tools = tools;
    options.middleware = vec![deny_wipe("R-hook")];
    options.clock = Some(clock);
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    define_agent(Arc::new(model), Budget::new(4), options).expect("a valid agent")
}

/// The `run.error` code of the last event, if any.
pub fn error_code(events: &[AgentEvent]) -> Option<String> {
    match events.last() {
        Some(AgentEvent::RunError { error }) => error.code.clone(),
        _ => None,
    }
}

/// The audit failure an error is, if any.
pub fn audit_failure(error: &BoxError) -> Option<&lugos_governance::AuditFailed> {
    error.downcast_ref::<lugos_governance::AuditFailed>()
}

/// A run state of `run_id` whose agent is `agent`.
pub fn state(run_id: &str, agent: &str) -> SerializedRunState {
    from_json(json!({
        "version": 1, "runId": run_id, "agent": agent,
        "messages": [{ "role": "user", "content": [{ "type": "text", "text": agent }] }],
        "step": 1, "usage": { "inputTokens": 1, "outputTokens": 0 },
        "pendingToolCalls": [], "toolResults": [], "approvals": [],
    }))
}

/// An ended run record of `run_id` whose agent is `agent`.
pub fn ended(run_id: &str, agent: &str) -> lugos_core::RunRecord {
    from_json(json!({
        "runId": run_id, "state": state(run_id, agent), "status": "ended", "version": 0, "journal": [],
    }))
}

/// A managed memory store of each kind.
pub struct Stores {
    pub runs: Arc<dyn lugos_hitl::ManagedRunStoreShape>,
    pub approvals: Arc<dyn lugos_hitl::ManagedApprovalStoreShape>,
    pub conversations: Arc<dyn ManagedConversationStoreShape>,
    /// The same stores' lifecycles, runs, approvals and conversations: a trait object of a
    /// managed store does not coerce to its lifecycle before Rust 1.86.
    pub lifecycles: [Arc<dyn LifecycleShape>; 3],
}

pub fn memory_stores(clock: Arc<dyn Clock>) -> Stores {
    let runs = Arc::new(lugos_hitl::managed_memory_run_store(Arc::clone(&clock)));
    let approvals = Arc::new(lugos_hitl::managed_memory_approval_store(Arc::clone(&clock)));
    let talks = conversations(clock);
    Stores {
        lifecycles: [runs.clone(), approvals.clone(), talks.clone()],
        runs,
        approvals,
        conversations: talks,
    }
}

/// A scope of `tenant` with the label `subject`.
pub fn subject(tenant: &str, subject: &str) -> ScopeShape {
    from_json(json!({ "tenant": tenant, "labels": { "subject": subject } }))
}

/// Core stores over which a run goes, and its clock and ids.
pub struct RunWorld {
    pub runs: Arc<dyn lugos_core::RunStore>,
    pub approvals: Arc<dyn lugos_core::ApprovalStore>,
    pub conversations: Arc<dyn ConversationStore>,
    pub clock: Arc<dyn Clock>,
}

/// A durable run that calls `send`, is approved through a desk and resumed to its end, its
/// exchange in `conversation_id`: its run id and result.
pub fn approved_run(
    world: &RunWorld,
    prefix: &str,
    conversation_id: &str,
) -> (String, lugos_core::RunResult) {
    let mut options =
        lugos_hitl::DeskOptions::new(Arc::clone(&world.approvals), Arc::clone(&world.clock));
    options.runs = Some(lugos_hitl::DurableRuns {
        store: Arc::clone(&world.runs),
        ids: Arc::new(sequential_ids(&format!("{prefix}lease-"))),
        lease_ms: LEASE_MS,
    });
    let desk = lugos_hitl::create_approvals(options).expect("a desk");
    let first = scripted(
        vec![write_tool("send")],
        vec![call_turn(&["send"], "{}")],
        Arc::clone(&world.clock),
        prefix,
        vec![],
    );
    let mut options = lugos_core::RunOptions::default();
    options.durable = Some(desk.durable_run().expect("durable"));
    options.conversation = Some(lugos_core::Conversation::new(
        Arc::clone(&world.conversations),
        Some(conversation_id.to_owned()),
    ));
    let asked_events = interrupts(&collect(first.run("Send hello.", options).expect("runs")));
    let (request_id, run_state) = asked(&asked_events[0]);
    block_on(async {
        desk.record(&asked_events, &lugos_hitl::RecordOptions::new(["ana"], DAY))
            .await
            .expect("recorded");
        desk.answer(&request_id, from_json(json!({ "actor": "ana", "answer": "approved" })))
            .await
            .expect("answered");
        let lugos_hitl::ResumeReadiness::Ready { resume, approvals, durable, .. } =
            desk.resume_options(&run_state.run_id, None).await.expect("read")
        else {
            panic!("not ready")
        };
        let second = scripted(
            vec![write_tool("send")],
            vec![text_turn("Sent.")],
            Arc::clone(&world.clock),
            &format!("{prefix}r-"),
            vec![],
        );
        let mut options = lugos_core::RunOptions::default();
        options.durable = durable;
        options.conversation =
            Some(lugos_core::Conversation::new(Arc::clone(&world.conversations), None));
        let result = second.resume(&resume, approvals, options).expect("resumes").result().await;
        (run_state.run_id, result)
    })
}

/// Every summary id of `store` under `scope`.
pub fn listed(store: &dyn LifecycleShape, scope: &ScopeShape) -> Vec<lugos_hitl::SummaryShape> {
    block_on(store.list(&ListQueryShape::new(1_000), scope)).expect("listed").items
}

/// Every summary of `store` under `scope` with `labels`.
pub fn listed_with(
    store: &dyn LifecycleShape,
    scope: &ScopeShape,
    labels: &[(&str, &str)],
) -> Vec<lugos_hitl::SummaryShape> {
    let mut query = ListQueryShape::new(1_000);
    query.labels =
        labels.iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())).collect();
    block_on(store.list(&query, scope)).expect("listed").items
}
