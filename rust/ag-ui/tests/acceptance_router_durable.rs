// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/acceptance/durable.test.ts
//!
//! Durable runs served by the router (ADR 0008, section 8): router instances over one approval
//! store and one run store, each standing for a process. A test kills an instance right after a
//! run store write it chooses is applied: that write, and every later run store call of the
//! instance, never settles, so the instance's run stops there, as if its process had died.

mod support;

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_ag_ui::{AguiRouterOptions, AguiStart, AguiStartContext, Serve, agui_router};
use lugos_core::{
    AbortSignal, Acquired, BoxError, Created, Lease, RecordLease, RunRecord, RunStatus, RunStore,
    RunWrite, Written,
};
use lugos_hitl::{
    ApprovalDesk, DeskOptions, DurableRuns, MemoryApprovalStore, MemoryRunStore, RecordOptions,
    create_approvals, memory_approval_store, memory_run_store,
};
use lugos_testing::{FakeModel, fake_model, sequential_ids};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use support::router::{
    Answered, DAY, FUTURE, Log, MovableClock, Queue, agent_with_ids, approval_tool, approvals,
    approve, resolved, resume_request, run_request, send, text_turn, tool_turn,
};
use support::{Script, Seen, Tasks, done, push, requests_of, seen};

/// The lease length of every instance's desk.
const LEASE_MS: u64 = 60_000;

/// Kills an instance once a write applies an outcome to a journal entry: a settle.
fn after_settle(update: &RunWrite) -> bool {
    update.entry.as_ref().is_some_and(|entry| entry.outcome.is_some())
}

/// Kills an instance once a write adds an entry without outcome: a begin.
fn after_begin(update: &RunWrite) -> bool {
    update.entry.as_ref().is_some_and(|entry| entry.outcome.is_none())
}

/// Kills an instance once a write saves an interrupt state.
fn after_interrupt(update: &RunWrite) -> bool {
    update.status == Some(RunStatus::Interrupted)
}

type Kill = fn(&RunWrite) -> bool;

/// The run store as one process sees it.
struct Mortal {
    inner: Arc<MemoryRunStore>,
    dead: AtomicBool,
    kill: Mutex<Option<Kill>>,
}

impl Mortal {
    fn alive<'a, T: Send + 'a>(&self, call: BoxFuture<'a, T>) -> BoxFuture<'a, T> {
        if self.dead.load(Ordering::SeqCst) { future::pending().boxed() } else { call }
    }
}

impl RunStore for Mortal {
    fn create(&self, record: RunRecord) -> BoxFuture<'_, Result<Created, BoxError>> {
        self.alive(self.inner.create(record))
    }

    fn load<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<RunRecord>, BoxError>> {
        self.alive(self.inner.load(run_id))
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
    ) -> BoxFuture<'a, Result<Acquired, BoxError>> {
        self.alive(self.inner.acquire(run_id, version, lease, now))
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
    ) -> BoxFuture<'a, Result<Written, BoxError>> {
        let kill = self.kill.lock().expect("unpoisoned").is_some_and(|kill| kill(&update));
        let write = self.alive(self.inner.write(run_id, lease, update));
        async move {
            let written = write.await;
            if kill {
                self.dead.store(true, Ordering::SeqCst);
                return future::pending().await;
            }
            written
        }
        .boxed()
    }
}

/// Stores, a movable clock at 2200-01-01 and a tool log shared by every instance. `assigned` holds
/// each `assign` call: the actor it saw and the request ids it assigned.
struct World {
    tools: &'static [&'static str],
    clock: Arc<MovableClock>,
    approvals: Arc<MemoryApprovalStore>,
    runs: Arc<MemoryRunStore>,
    log: Log,
    assigned: Seen<(String, Vec<String>)>,
}

/// A process serving the agent `writer`.
struct Instance {
    tasks: Tasks,
    serve: Serve,
    queue: Queue,
    runs: Arc<Mortal>,
}

impl World {
    fn new(tools: &'static [&'static str]) -> Self {
        Self {
            tools,
            clock: MovableClock::new(FUTURE),
            approvals: Arc::new(memory_approval_store()),
            runs: Arc::new(memory_run_store()),
            log: Log::default(),
            assigned: Seen::default(),
        }
    }

    fn desk(&self, runs: &Arc<Mortal>, name: &str) -> Arc<ApprovalDesk> {
        let mut options = DeskOptions::new(self.approvals.clone(), self.clock.clone());
        let ids = Arc::new(sequential_ids(&format!("{name}-owner-")));
        options.runs = Some(DurableRuns { store: runs.clone(), ids, lease_ms: LEASE_MS });
        Arc::new(create_approvals(options).expect("a desk"))
    }

    fn instance(&self, name: &str) -> Instance {
        let runs = Arc::new(Mortal {
            inner: self.runs.clone(),
            dead: AtomicBool::new(false),
            kill: Mutex::new(None),
        });
        let (desk, tasks, queue) = (self.desk(&runs, name), Tasks::default(), Queue::default());
        let (models, starting, marker) = (queue.clone(), desk.clone(), name.to_owned());
        let start = move |ctx: AguiStartContext| {
            let mut start = AguiStart::new("Publish the summary.", marker.clone());
            start.model = models.lock().expect("unpoisoned").pop_front();
            if !ctx.resuming {
                start.durable = Some(starting.durable_run().expect("a desk with runs"));
            }
            done(start.into())
        };
        let mut options = AguiRouterOptions::new(start, tasks.spawn());
        let tools = self.tools.iter().map(|tool| approval_tool(tool, &self.log)).collect();
        let (model, ids) = (Arc::new(fake_model(Vec::new())), format!("{name}-"));
        let writer = agent_with_ids(model, "writer", &ids, tools, None);
        options.agents.insert("writer".to_owned(), Arc::new(writer));
        let mut hooks = approvals(desk);
        let assigned = self.assigned.clone();
        hooks.assign = Some(Arc::new(move |events, ctx| {
            let ids = requests_of(&events).into_iter().map(|request| request.request_id).collect();
            push(&assigned, (ctx.actor, ids));
            done(RecordOptions::new(["editor"], DAY))
        }));
        options.approvals = Some(hooks);
        let serve = agui_router(options).expect("a router");
        Instance { tasks, serve, queue, runs }
    }

    /// When the lease the run store holds for `run_id` expires.
    fn lease(&self, run_id: &str) -> u64 {
        let record = futures::executor::block_on(self.runs.load(run_id)).expect("a read");
        record.and_then(|record| record.lease).expect("a lease").expires_at
    }

    /// The stored approval record of a request, in its JSON form.
    fn record(&self, request_id: &str) -> Value {
        use lugos_core::ApprovalStore;
        json!(futures::executor::block_on(self.approvals.get(request_id)).expect("a read"))
    }
}

impl Instance {
    /// Queues a scripted model for the next run of this instance and returns it.
    fn next(&self, script: Script) -> Arc<FakeModel> {
        let model = Arc::new(fake_model(script));
        self.queue.lock().expect("unpoisoned").push_back(model.clone());
        model
    }

    fn new_run(&self, run_id: &str) -> Answered {
        send(&self.tasks, &self.serve, run_request("editor", run_id))
    }

    fn resume(&self, run_id: &str, entries: &[Value]) -> Answered {
        send(&self.tasks, &self.serve, resume_request("writer", Some("editor"), run_id, entries))
    }

    /// Resumes, and dies right after the first write that `kill` matches.
    fn die_resuming(&self, kill: Kill, run_id: &str, entries: &[Value]) {
        *self.runs.kill.lock().expect("unpoisoned") = Some(kill);
        let request = resume_request("writer", Some("editor"), run_id, entries);
        let _response = self.tasks.block_on((self.serve)(request, AbortSignal::default()));
        self.tasks.settle();
        assert!(self.runs.dead.load(Ordering::SeqCst), "the instance is still alive");
    }
}

/// FR-DU5: given the plugin with a desk whose runs use memoryRunStore, a scenario run interrupted
/// for publish's approval, a resumed execution killed after publish's settle, a second app instance
/// over the same stores and a run killed after publish's begin, when the client resumes the first
/// run approved, raw resends of the same entries by the same actor go to the second app before
/// expiresAt, at it and after the run ended, and the begun run is resent at expiresAt then resumed
/// with { answer: 'approved', input } and { answer: 'approved' }, then the resend before expiresAt
/// gets 409, the one at expiresAt ends with success with publish run once in total, the last gets
/// 409; the begun run's resend ends with an interrupt listing the unknown-outcome request, the
/// resume with input gets 400 with the record pending and nothing run, and the plain approval runs
/// publish once more and ends with success
#[test]
fn a_run_is_recovered_once_its_lease_expired() {
    let w = World::new(&["publish"]);
    let a = w.instance("a");
    a.next(tool_turn(&["publish"]));
    let first = a.new_run("r1");
    let (entries, run_id) = ([approve(&first.interrupts()[0])], first.core_run_id());
    a.next(text_turn(&["Published."]));
    a.die_resuming(after_settle, "r2", &entries);
    assert_eq!(w.log.ran(), ["publish"]);

    let b = w.instance("b");
    let expires_at = w.lease(&run_id);
    w.clock.set(expires_at - 1);
    assert_eq!(b.resume("r3", &entries).status, 409);
    w.clock.set(expires_at);
    b.next(text_turn(&["Published."]));
    assert!(b.resume("r4", &entries).succeeded());
    assert_eq!(w.log.ran(), ["publish"]);
    assert_eq!(b.resume("r5", &entries).status, 409);

    let c = w.instance("c");
    c.next(tool_turn(&["publish"]));
    let begun = c.new_run("r6");
    let (entries, begun) = ([approve(&begun.interrupts()[0])], begun.core_run_id());
    c.die_resuming(after_begin, "r7", &entries);
    w.clock.set(w.lease(&begun));
    let d = w.instance("d");
    let resent = d.resume("r8", &entries);
    assert_eq!(resent.last()["outcome"]["interrupts"][0]["reason"], "outcome_unknown");
    let unknown = resent.interrupts().remove(0);
    let record = w.record(&unknown);
    assert_eq!((&record["runId"], &record["status"]), (&json!(begun), &json!("pending")));

    let edited = json!({ "answer": "approved", "input": { "text": "other" } });
    assert_eq!(d.resume("r9", &[resolved(&unknown, edited)]).status, 400);
    assert_eq!(w.record(&unknown)["status"], "pending");
    assert_eq!(w.log.started(), ["publish"]);

    d.next(text_turn(&["Published."]));
    assert!(d.resume("r10", &[approve(&unknown)]).succeeded());
    assert_eq!(w.log.ran(), ["publish", "publish"]);
}

/// FR-DU8: given the plugin with a desk whose runs use memoryRunStore, a run resumed approved whose
/// resumed execution interrupts again and is killed after its interrupt save, before the recording,
/// and a second app instance over the same stores, when the same actor resends the first resume
/// entries, then resumes the new request approved, then the resend streams RUN_FINISHED with an
/// interrupt outcome listing the new request, recorded through the plugin's path (its asker and
/// assign), and nothing runs; the second resume runs the run to success
#[test]
fn requests_saved_but_never_recorded_are_recorded_by_a_resend() {
    let w = World::new(&["publish", "archive"]);
    let a = w.instance("a");
    a.next(tool_turn(&["publish"]));
    let entries = [approve(&a.new_run("r1").interrupts()[0])];
    a.next(tool_turn(&["archive"]));
    a.die_resuming(after_interrupt, "r2", &entries);
    assert_eq!(w.log.ran(), ["publish"]);
    assert_eq!(seen(&w.assigned).len(), 1);

    let b = w.instance("b");
    let unused = b.next(text_turn(&["Archived."]));
    let resent = b.resume("r3", &entries);
    assert_eq!(resent.last()["outcome"]["interrupts"][0]["reason"], "tool_approval");
    let archive = resent.interrupts().remove(0);
    let record = w.record(&archive);
    assert_eq!(record["toolName"], "archive");
    assert_eq!((&record["status"], &record["assignees"]), (&json!("pending"), &json!(["editor"])));
    assert_eq!(seen(&w.assigned).pop(), Some(("editor".to_owned(), vec![archive.clone()])));
    assert_eq!(w.log.started(), ["publish"]);
    assert!(unused.requests().is_empty());

    b.next(text_turn(&["Archived."]));
    assert!(b.resume("r4", &[approve(&archive)]).succeeded());
    assert_eq!(w.log.ran(), ["publish", "archive"]);
}
