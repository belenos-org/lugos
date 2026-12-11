// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/acceptance/durable.test.ts
//!
//! Durable runs (ADR 0011, section 10; ADR 0008): FR-A2A9 and FR-A2A10, through `lugos-hitl`'s
//! desk with a run store, several processes and the in-process server. A process is killed by a
//! save that never answers: it never settles, like a dead process, and the test drops its run.

mod support;

use futures::channel::oneshot;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, ApprovalAnswer, BoxError, Budget, Clock, JournalEntry,
    ModelStreamPart, RunHandle, RunOptions, RunStore, Save, SavePort, StopReason, Written,
    define_agent,
};
use lugos_hitl::{
    AnswerInput, AnswerOutcome, ApprovalDesk, DeskOptions, DurableRuns, RecordOptions,
    ResumeReadiness, create_approvals, memory_approval_store, memory_run_store,
};
use lugos_testing::{FakeModel, fake_model, sequential_ids};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use support::{
    AGENT_URL, Keys, TckExecutor, TestTransport, a2a_server, agent_card, call_turn, keyed,
    text_turn, tool_results_in,
};

const DAY: u64 = 86_400_000;
const LEASE_MS: u64 = 1_000;

/// A clock the test moves.
struct MovableClock(AtomicU64);

impl Clock for MovableClock {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

fn collect(handle: RunHandle) -> Vec<AgentEvent> {
    block_on(handle.collect())
}

fn interrupts_in(events: &[AgentEvent]) -> Vec<AgentEvent> {
    events.iter().filter(|event| matches!(event, AgentEvent::Interrupt { .. })).cloned().collect()
}

fn request_json(event: &AgentEvent) -> Value {
    let AgentEvent::Interrupt { request, .. } = event else { panic!("not an interrupt") };
    serde_json::to_value(request).expect("JSON")
}

fn run_id_in(event: &AgentEvent) -> String {
    let AgentEvent::Interrupt { state, .. } = event else { panic!("not an interrupt") };
    state.run_id.clone()
}

/// `port`, in a process that dies at its first `settle` save: that save never answers.
struct KilledAtSettle {
    port: Arc<dyn SavePort>,
    killed: Mutex<Option<oneshot::Sender<()>>>,
}

impl KilledAtSettle {
    fn new(port: Arc<dyn SavePort>) -> (Arc<Self>, oneshot::Receiver<()>) {
        let (sender, receiver) = oneshot::channel();
        (Arc::new(Self { port, killed: Mutex::new(Some(sender)) }), receiver)
    }
}

impl SavePort for KilledAtSettle {
    fn journal(&self) -> &[JournalEntry] {
        self.port.journal()
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        if !matches!(save, Save::Settle { .. }) {
            return self.port.save(save);
        }
        if let Some(killed) = self.killed.lock().expect("unpoisoned").take() {
            let _ = killed.send(());
        }
        future::pending().boxed()
    }
}

/// Runs `handle` until the process dies, then drops the run it left behind.
fn until_killed(killed: oneshot::Receiver<()>, handle: RunHandle) {
    let run = handle.collect::<Vec<_>>();
    block_on(future::select(run.boxed(), killed));
}

fn durable(port: Arc<dyn SavePort>) -> RunOptions {
    let mut options = RunOptions::default();
    options.durable = Some(port);
    options
}

/// A process: a new connection, and an agent over it.
struct Process {
    agent: Agent,
    model: Arc<FakeModel>,
}

/// What the processes share: a server, a desk with its stores, and a clock.
struct World {
    executor: Arc<TckExecutor>,
    wire: Arc<TestTransport>,
    clock: Arc<MovableClock>,
    runs: Arc<dyn RunStore>,
    desk: ApprovalDesk,
    keys: Keys,
    processes: Mutex<u32>,
}

/// The options of a ready run.
struct Ready {
    resume: lugos_core::SerializedRunState,
    approvals: lugos_core::Approvals,
    durable: Arc<dyn SavePort>,
}

impl World {
    fn new() -> Self {
        let executor = TckExecutor::new();
        let wire = TestTransport::new(a2a_server(
            agent_card(json!({})),
            executor.clone(),
            None,
            AGENT_URL,
        ));
        let clock = Arc::new(MovableClock(AtomicU64::new(1_000)));
        let runs: Arc<dyn RunStore> = Arc::new(memory_run_store());
        let mut options = DeskOptions::new(Arc::new(memory_approval_store()), clock.clone());
        let ids = Arc::new(sequential_ids("lease-"));
        options.runs = Some(DurableRuns { store: runs.clone(), ids, lease_ms: LEASE_MS });
        let desk = create_approvals(options).expect("a valid desk");
        Self { executor, wire, clock, runs, desk, keys: Keys::default(), processes: Mutex::new(0) }
    }

    /// Starts a new process: a new connection and an agent over it, following `script`.
    fn process(&self, script: Vec<Vec<ModelStreamPart>>) -> Process {
        let mut connecting = A2aOptions::new(AGENT_URL, self.wire.clone());
        connecting.name = Some("weather".to_owned());
        let connection = block_on(connect_a2a(connecting)).expect("connected");
        let model = Arc::new(fake_model(script));
        let mut count = self.processes.lock().expect("unpoisoned");
        *count += 1;
        let mut options = AgentOptions::default();
        options.name = "assistant".to_owned();
        options.tools = vec![keyed(connection.tool, &self.keys)];
        options.clock = Some(self.clock.clone());
        options.ids = Some(Arc::new(sequential_ids(&format!("p{count}-"))));
        let agent = define_agent(model.clone(), Budget::new(4), options).expect("a valid agent");
        Process { agent, model }
    }

    fn messages(&self) -> Vec<Value> {
        self.wire.messages()
    }

    fn keys(&self) -> Vec<String> {
        self.keys.lock().expect("unpoisoned").clone()
    }

    /// Records `asked` and answers its one request approved, with `content` when given.
    fn approve(&self, asked: &[AgentEvent], content: Option<Value>) -> String {
        let mut options = RecordOptions::new(Vec::<String>::new(), DAY);
        options.asker = Some("alice".to_owned());
        block_on(self.desk.record(asked, &options)).expect("recorded");
        let request_id = request_json(&asked[0])["requestId"].as_str().expect("an id").to_owned();
        let answer = ApprovalAnswer::Approved { input: None, content };
        let input = AnswerInput { actor: "alice".to_owned(), answer };
        let answered = block_on(self.desk.answer(&request_id, input)).expect("answered");
        assert!(matches!(answered, AnswerOutcome::Ok { .. }), "the answer was {answered:?}");
        request_id
    }

    fn ready(&self, run_id: &str) -> Ready {
        match block_on(self.desk.resume_options(run_id, None)).expect("read") {
            ResumeReadiness::Ready { resume, approvals, durable: Some(durable), .. } => {
                Ready { resume, approvals, durable }
            }
            _ => panic!("not ready"),
        }
    }

    fn resume(&self, process: &Process, ready: Ready) -> RunHandle {
        let Ready { resume, approvals, durable: port } = ready;
        process.agent.resume(&resume, approvals, durable(port)).expect("resumes")
    }
}

/// A recovery: its events, its interrupts, and the messages its retry sent.
struct Recovery {
    recovered: Vec<AgentEvent>,
    asked: Vec<AgentEvent>,
    retried: Vec<Value>,
}

/// After a process died at `run_id`'s settle: the next one recovers, is asked, approved.
fn recover_and_retry(shared: &World, run_id: &str) -> Recovery {
    let stranded = block_on(shared.runs.load(run_id)).expect("loaded").expect("a record");
    let lease = stranded.lease.expect("a lease");
    shared.clock.0.store(lease.expires_at, Ordering::SeqCst);
    let recovering = shared.ready(run_id);
    let second = shared.process(vec![text_turn("Not asked.")]);
    let recovered = collect(shared.resume(&second, recovering));
    let asked = interrupts_in(&recovered);
    let before = shared.messages().len();
    shared.approve(&asked, None);
    let retrying = shared.ready(run_id);
    let third = shared.process(vec![text_turn("Done.")]);
    collect(shared.resume(&third, retrying));
    Recovery { recovered, asked, retried: shared.messages()[before..].to_vec() }
}

/// FR-A2A9: given @lugos/hitl’s desk with memoryApprovalStore and runs: { store: memoryRunStore(),
/// ... }; a durable run whose (external) A2A tool asks once; the interrupt recorded and answered
/// approved through the desk; a second process with a new connection acting on desk.resumeOptions,
/// when the second process runs, then it ends end with the task’s value; the server saw exactly one
/// first message and one follow-up, on the same task; the run record’s state holds the request’s
/// carry and the approval record does not
#[test]
fn second_process() {
    let shared = World::new();
    let first = shared.process(vec![
        call_turn("weather", json!("tck-input-required weather")),
        text_turn("Not asked."),
    ]);
    let port = shared.desk.durable_run().expect("a desk with runs");
    let events = collect(first.agent.run("Ask the remote agent.", durable(port)).expect("starts"));
    let asked = interrupts_in(&events);
    assert_eq!(asked.len(), 1);
    let run_id = run_id_in(&asked[0]);
    let carry = request_json(&asked[0])["carry"].clone();
    assert!(carry.is_object());
    let request_id = shared.approve(&asked, Some(json!({ "reply": "Paris" })));

    // The carry is kept at rest in the run record's state.
    let waiting = block_on(shared.runs.load(&run_id)).expect("loaded").expect("a record");
    let at_rest = serde_json::to_string(&waiting.state).expect("JSON");
    assert!(at_rest.contains(&carry.to_string()), "{at_rest}");
    let resumed = shared.ready(&run_id);
    let second = shared.process(vec![text_turn("Sunny in Paris.")]);
    let ended = collect(shared.resume(&second, resumed));

    assert!(matches!(
        ended.last(),
        Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. })
    ));
    let seen = shared.executor.seen();
    let results = tool_results_in(&second.model, 0);
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["kind"], "value");
    assert_eq!(
        results[0]["output"],
        json!({ "text": "It is sunny in Paris.", "taskId": seen[0].task_id, "contextId": seen[0].context_id })
    );
    assert_eq!(seen.iter().map(|s| s.follow_up).collect::<Vec<_>>(), [false, true]);
    assert_eq!(seen[1].task_id, seen[0].task_id);
    let stored = block_on(shared.desk.get(&request_id)).expect("read").expect("a record");
    let text = serde_json::to_string(&stored).expect("JSON");
    assert!(text.contains("\"status\":\"approved\""), "{text}");
    assert!(!text.contains(&carry.to_string()), "{text}");
    assert!(!text.contains(&seen[0].task_id), "{text}");
}

/// FR-A2A10: given a durable run whose save port stops answering at the tool’s settle after its
/// first SendMessage reached the server (the process dies); the same after the round-1 follow-up of
/// FR-A2A7 reached it, when each is recovered and its unknown-outcome request is answered approved,
/// then each recovery ends interrupted with an unknown-outcome request for the tool’s key;
/// approved, execute runs once more and sends one SendMessage whose messageId equals the first
/// message’s, <key>:0, with no taskId or contextId
#[test]
fn recovery() {
    // The process dies after its first message reached the server.
    let early = World::new();
    let (dying, killed) = KilledAtSettle::new(early.desk.durable_run().expect("a desk with runs"));
    let first = early.process(vec![call_turn("weather", json!("tck-complete-task weather"))]);
    until_killed(killed, first.agent.run("Ask the remote agent.", durable(dying)).expect("starts"));
    assert_eq!(early.executor.seen().len(), 1);
    let key = early.keys()[0].clone();
    let run_id = key.split(':').next().expect("a run id").to_owned();
    let one = recover_and_retry(&early, &run_id);
    let last = one.recovered.last();
    assert!(matches!(
        last,
        Some(AgentEvent::RunFinished { stop_reason: StopReason::Interrupted, .. })
    ));
    let unknown: Vec<Value> =
        one.asked.iter().map(|asked| request_json(asked)["outcomeUnknown"].clone()).collect();
    assert_eq!(unknown, [json!({ "key": key })]);
    assert_eq!(early.keys(), [key.clone(), key.clone()]);
    assert_eq!(
        one.retried,
        [
            json!({ "messageId": format!("{key}:0"), "role": "ROLE_USER", "parts": [{ "text": "tck-complete-task weather" }] })
        ]
    );
    assert_eq!(early.messages()[0]["messageId"], format!("{key}:0"));

    // The process dies after the round-1 follow-up reached the server.
    let late = World::new();
    let asking = late.process(vec![
        call_turn("weather", json!("tck-input-required weather")),
        text_turn("Not asked."),
    ]);
    let port = late.desk.durable_run().expect("a desk with runs");
    let events = collect(asking.agent.run("Ask the remote agent.", durable(port)).expect("starts"));
    let asked = interrupts_in(&events);
    let late_run = run_id_in(&asked[0]);
    late.approve(&asked, Some(json!({ "reply": "Paris" })));
    let resuming = late.ready(&late_run);
    let (killing, killed) = KilledAtSettle::new(resuming.durable.clone());
    let second = late.process(vec![text_turn("Not asked.")]);
    let handle = second
        .agent
        .resume(&resuming.resume, resuming.approvals, durable(killing))
        .expect("resumes");
    until_killed(killed, handle);
    let follow_ups: Vec<bool> = late.executor.seen().iter().map(|s| s.follow_up).collect();
    assert_eq!(follow_ups, [false, true]);
    let late_key = late.keys()[0].clone();
    let two = recover_and_retry(&late, &late_run);
    let unknown: Vec<Value> =
        two.asked.iter().map(|asked| request_json(asked)["outcomeUnknown"].clone()).collect();
    assert_eq!(unknown, [json!({ "key": late_key })]);
    assert_eq!(late.keys(), [late_key.clone(), late_key.clone(), late_key.clone()]);
    assert_eq!(
        two.retried,
        [
            json!({ "messageId": format!("{late_key}:0"), "role": "ROLE_USER", "parts": [{ "text": "tck-input-required weather" }] })
        ]
    );
}
