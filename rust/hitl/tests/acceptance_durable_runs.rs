// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/acceptance/durable-runs.test.ts
//!
//! Durable runs through the desk (ADR 0008, sections 1, 3, 4 and 8): FR-RS2, FR-LS4, FR-DU1,
//! FR-DU2, FR-DU6 and FR-DU7, through real agent runs over `memory_run_store`.

mod support;

use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{
    Acquired, AgentEvent, ApprovalRecord, ApprovalStore, ApprovalUpdate, ApprovalWrite, BoxError,
    CheckpointPoint, Clock, Created, Lease, RecordLease, RunClaim, RunOptions, RunRecord,
    RunStatus as RecordStatus, RunStore, RunWrite, Save, SavePort, SerializedRunState, StopReason,
    StoredRun, Written,
};
use lugos_hitl::{
    ApprovalDesk, DeskOptions, DurableRuns, MemoryApprovalStore, MemoryRunStore, RecordOptions,
    ResumeReadiness, RunStatus, create_approvals, memory_approval_store, memory_run_store,
    run_status,
};
use lugos_testing::{run_store_contract, sequential_ids};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::durable::{AGENT, Dying, INPUT, World, begin_key, scenario};
use support::{
    MovableClock, answer, collect, from_json, interrupts, is_config_error, readiness_json,
    requests, run_id_of, stop_reason_of, text_turn,
};

const DAY: u64 = 86_400_000;
const LEASE_MS: u64 = 1_000;

fn recording() -> RecordOptions {
    RecordOptions::new(["editor"], DAY)
}

/// A desk with runs over memory stores, a movable clock at 1,000 and lease ids `lease-N`.
struct Durable {
    clock: Arc<MovableClock>,
    approvals: Arc<dyn ApprovalStore>,
    runs: Arc<dyn RunStore>,
    desk: ApprovalDesk,
}

fn durable_desk(
    approvals: Option<Arc<dyn ApprovalStore>>,
    runs: Option<Arc<dyn RunStore>>,
) -> Durable {
    let clock = MovableClock::new(1_000);
    let approvals = approvals.unwrap_or_else(|| Arc::new(memory_approval_store()));
    let runs = runs.unwrap_or_else(|| Arc::new(memory_run_store()));
    let mut options = DeskOptions::new(approvals.clone(), clock.clone());
    options.runs = Some(DurableRuns {
        store: runs.clone(),
        ids: Arc::new(sequential_ids("lease-")),
        lease_ms: LEASE_MS,
    });
    let desk = create_approvals(options).expect("a valid desk");
    Durable { clock, approvals, runs, desk }
}

fn durable_options(port: Arc<dyn SavePort>) -> RunOptions {
    let mut options = RunOptions::default();
    options.durable = Some(port);
    options
}

fn load(runs: &Arc<dyn RunStore>, run_id: &str) -> Option<RunRecord> {
    block_on(runs.load(run_id)).expect("loaded")
}

fn port(desk: &ApprovalDesk) -> Arc<dyn SavePort> {
    desk.durable_run().expect("a desk with runs")
}

fn save(port: &Arc<dyn SavePort>, save: Save) -> Written {
    block_on(port.save(save)).expect("saved")
}

fn created(state: &SerializedRunState) -> Save {
    Save::Checkpoint { point: CheckpointPoint::Created, state: state.clone() }
}

/// A run store that counts its writes.
struct Counting {
    inner: MemoryRunStore,
    writes: AtomicUsize,
    created: Mutex<Vec<Option<RecordLease>>>,
}

impl RunStore for Counting {
    fn create(&self, record: RunRecord) -> BoxFuture<'_, Result<Created, BoxError>> {
        self.created.lock().expect("unpoisoned").push(record.lease.clone());
        self.inner.create(record)
    }

    fn load<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<RunRecord>, BoxError>> {
        self.inner.load(run_id)
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
    ) -> BoxFuture<'a, Result<Acquired, BoxError>> {
        self.inner.acquire(run_id, version, lease, now)
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
    ) -> BoxFuture<'a, Result<Written, BoxError>> {
        self.writes.fetch_add(1, Ordering::SeqCst);
        self.inner.write(run_id, lease, update)
    }
}

fn counting() -> Arc<Counting> {
    Arc::new(Counting {
        inner: memory_run_store(),
        writes: AtomicUsize::new(0),
        created: Mutex::default(),
    })
}

/// An approval store that records the name of each method called.
struct Recording {
    inner: MemoryApprovalStore,
    calls: Mutex<Vec<&'static str>>,
}

impl Recording {
    fn seen(&self, name: &'static str) {
        self.calls.lock().expect("unpoisoned").push(name);
    }
}

impl ApprovalStore for Recording {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        self.seen("saveRun");
        self.inner.save_run(run_id, state)
    }
    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<StoredRun>, BoxError>> {
        self.seen("loadRun");
        self.inner.load_run(run_id)
    }
    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
    ) -> BoxFuture<'a, Result<RunClaim, BoxError>> {
        self.seen("claimRun");
        self.inner.claim_run(run_id, version)
    }
    fn put(&self, record: ApprovalRecord) -> BoxFuture<'_, Result<ApprovalWrite, BoxError>> {
        self.seen("put");
        self.inner.put(record)
    }
    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        self.seen("get");
        self.inner.get(request_id)
    }
    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
    ) -> BoxFuture<'a, Result<Option<ApprovalWrite>, BoxError>> {
        self.seen("answer");
        self.inner.answer(request_id, version, update)
    }
    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        self.seen("pendingFor");
        self.inner.pending_for(assignee)
    }
    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        self.seen("forRun");
        self.inner.for_run(run_id)
    }
}

/// FR-RS2: given memoryRunStore() from @lugos/hitl, and the harness's JSON run store, when
/// runStoreContract runs against each, then every case passes
#[test]
fn memory_run_store_passes_the_run_store_contract() {
    // The harness's JSON run store is a double of the reference's kill-point harness, which this
    // port does not carry: the contract runs against memory_run_store alone.
    let cases = run_store_contract(memory_run_store);
    assert!(!cases.is_empty());
    for case in cases {
        assert_eq!(block_on(case.run()), Ok(()), "{}", case.name);
    }
}

/// FR-LS4: given a desk with runs: { store: memoryRunStore(), ids, leaseMs: 1000 } and a stored run whose lease expires at T; a durableRun() port reused for a second run, one used to resume, and a resume port used for a new run, when resumeOptions is called at T − 1 and at T; the old owner then saves through its port; release with the acquired version, then with a stale one; each misused port saves, then at T − 1 it gives claimed; at T it is ready, with expiresAt T + 1,000, version one more and the next IdGen id as owner; the old owner's save answers lost; the first release removes the lease and the second changes nothing. Each misused port answers lost to its first unfitting save and throws nothing; the store is unchanged
#[test]
fn leases_decide_who_resumes() {
    let store = counting();
    let Durable { clock, runs, desk, .. } = durable_desk(None, Some(store.clone()));
    let t = clock.now() + LEASE_MS;
    let events = collect(
        scenario(clock.clone(), true, "run-", &World::default()).run(INPUT, RunOptions::default()),
    );
    let AgentEvent::Interrupt { state, .. } = interrupts(&events).remove(0) else { unreachable!() };
    // A run with nothing left to answer, so that a lease alone decides.
    let mut state = *state;
    state.approvals.clear();
    let run_id = state.run_id.clone();
    let old = port(&desk);
    assert_eq!(save(&old, created(&state)), Written::Ok);
    let stored = load(&runs, &run_id).expect("a record");
    assert_eq!(stored.lease, Some(RecordLease { owner: "lease-1".to_owned(), expires_at: t }));

    clock.set(t - 1);
    let claimed = block_on(desk.resume_options(&run_id, None)).expect("read");
    assert_eq!(readiness_json(&claimed), json!({ "ready": false, "reason": "claimed" }));
    clock.set(t);
    let ready = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Ready { version, durable: Some(resumed), .. } = &ready else {
        panic!("ready")
    };
    assert_eq!(*version, stored.version + 1);
    let lease = load(&runs, &run_id).expect("a record").lease;
    assert_eq!(lease, Some(RecordLease { owner: "lease-2".to_owned(), expires_at: t + LEASE_MS }));
    let model = Save::Checkpoint { point: CheckpointPoint::Model, state: state.clone() };
    assert_eq!(save(&old, model), Written::Lost);

    block_on(desk.release(&run_id, *version)).expect("released");
    let released = load(&runs, &run_id);
    assert_eq!(released.as_ref().and_then(|record| record.lease.clone()), None);
    block_on(desk.release(&run_id, version - 1)).expect("released");
    assert_eq!(load(&runs, &run_id), released);
    // A stale release while a newer lease is live changes nothing either.
    let newer = block_on(desk.resume_options(&run_id, None)).expect("read");
    assert!(matches!(&newer, ResumeReadiness::Ready { version: next, .. } if *next == version + 1));
    let live = load(&runs, &run_id);
    let lease = live.as_ref().and_then(|record| record.lease.clone());
    assert_eq!(lease, Some(RecordLease { owner: "lease-3".to_owned(), expires_at: t + LEASE_MS }));
    let writes_before = store.writes.load(Ordering::SeqCst);
    block_on(desk.release(&run_id, *version)).expect("released");
    assert_eq!(load(&runs, &run_id), live);
    assert_eq!(store.writes.load(Ordering::SeqCst), writes_before);

    let before = load(&runs, &run_id);
    let with_id = |id: &str| SerializedRunState { run_id: id.to_owned(), ..state.clone() };
    let (other, third) = (with_id("run-other"), with_id("run-third"));
    let reused = port(&desk);
    assert_eq!(save(&reused, created(&other)), Written::Ok);
    let reused_record = load(&runs, "run-other");
    let begin = Save::Begin { entry: from_json(json!({ "key": "run-third:1:0" })) };
    let misuses = [
        (reused, created(&third)),
        (port(&desk), Save::Checkpoint { point: CheckpointPoint::Model, state: third.clone() }),
        (port(&desk), begin),
        (resumed.clone(), created(&third)),
    ];
    for (misused, misuse) in misuses {
        assert_eq!(save(&misused, misuse), Written::Lost);
    }
    assert_eq!(load(&runs, &run_id), before);
    assert_eq!(load(&runs, "run-other"), reused_record);
    assert_eq!(load(&runs, "run-third"), None);
}

/// Regression: M5 judge findings (52eb82d): keeps two ADR 0008 rules for direct desk users: a run
/// of another agent reads as missing before any claim, and a save port whose created save meets an
/// existing record answers lost
#[test]
fn another_agent_and_a_second_created_save() {
    let Durable { clock, runs, desk, .. } = durable_desk(None, None);
    let agent = scenario(clock, true, "run-", &World::default());
    let events = collect(agent.run(INPUT, durable_options(port(&desk))));
    let run_id = run_id_of(&events);
    let asked = interrupts(&events);
    block_on(desk.record(&asked, &recording())).expect("recorded");
    let request_id = requests(&asked).remove(0).request_id;
    block_on(desk.answer(&request_id, answer("editor", json!({ "answer": "approved" }))))
        .expect("ok");
    let before = load(&runs, &run_id);

    let missing = block_on(desk.resume_options(&run_id, Some("another-agent"))).expect("read");
    assert_eq!(readiness_json(&missing), json!({ "ready": false, "reason": "missing" }));
    assert_eq!(load(&runs, &run_id), before);

    let state = support::state_of(&asked);
    assert_eq!(save(&port(&desk), created(&state)), Written::Lost);
    assert_eq!(load(&runs, &run_id), before);
    let ready = block_on(desk.resume_options(&run_id, Some(AGENT))).expect("read");
    assert!(matches!(ready, ResumeReadiness::Ready { .. }));
}

/// FR-DU1: given an approval store double that records its calls; a desk with runs; a scenario run started with durable: desk.durableRun() and interrupted for publish's approval, when the interrupt is recorded, runAgent and resumeOptions are called before and after the answer, then the run store holds a record created with a lease from the desk's ids and clock; the approval store receives put and get but no saveRun, loadRun or claimRun; runAgent gives the agent's name from the record; before the answer resumeOptions lists the pending request; after it, it is ready with the answers and a durable port whose journal is the record's
#[test]
fn run_state_lives_in_the_run_store() {
    let approvals = Arc::new(Recording { inner: memory_approval_store(), calls: Mutex::default() });
    let store = counting();
    let Durable { clock, runs, desk, .. } =
        durable_desk(Some(approvals.clone()), Some(store.clone()));
    let agent = scenario(clock.clone(), true, "run-", &World::default());
    let events = collect(agent.run(INPUT, durable_options(port(&desk))));
    let run_id = run_id_of(&events);
    let lease = RecordLease { owner: "lease-1".to_owned(), expires_at: clock.now() + LEASE_MS };
    assert_eq!(*store.created.lock().expect("unpoisoned"), [Some(lease)]);
    assert_eq!(load(&runs, &run_id).map(|record| record.status), Some(RecordStatus::Interrupted));

    let asked = interrupts(&events);
    assert_eq!(asked.len(), 1);
    block_on(desk.record(&asked, &recording())).expect("recorded");
    assert_eq!(block_on(desk.run_agent(&run_id)).expect("read").as_deref(), Some(AGENT));
    let request_id = requests(&asked).remove(0).request_id;
    let waiting = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Pending { pending } = &waiting else { panic!("pending") };
    assert_eq!(
        pending.iter().map(|r| r.request_id.clone()).collect::<Vec<_>>(),
        [request_id.clone()]
    );
    block_on(desk.answer(&request_id, answer("editor", json!({ "answer": "approved" }))))
        .expect("ok");
    assert_eq!(block_on(desk.run_agent(&run_id)).expect("read").as_deref(), Some(AGENT));
    let ready = block_on(desk.resume_options(&run_id, None)).expect("read");
    let record = load(&runs, &run_id).expect("a record");
    let ResumeReadiness::Ready { resume, approvals: answers, version, durable: Some(durable) } =
        &ready
    else {
        panic!("ready")
    };
    assert_eq!(*resume, support::state_of(&asked));
    assert_eq!(
        serde_json::to_value(answers).expect("JSON"),
        json!({ request_id: { "answer": "approved" } })
    );
    assert_eq!(*version, record.version);
    assert_eq!(durable.journal(), record.journal.as_slice());
    let calls = approvals.calls.lock().expect("unpoisoned").clone();
    assert!(calls.contains(&"put") && calls.contains(&"get"));
    for method in ["saveRun", "loadRun", "claimRun"] {
        assert!(!calls.contains(&method), "{method}");
    }
}

/// FR-DU2: given a desk with runs; a recovered run interrupted with an unknown-outcome request, recorded with asker: 'alice' and assign giving ['editor'], when it is recorded and answered approved with an input, then approved, then the record holds outcomeUnknown with the key and assignees: ['editor']; the answer with input returns { kind: 'invalid' } and the record stays pending; the plain approval is stored approved
#[test]
fn an_unknown_outcome_request_takes_no_edited_input() {
    let Durable { clock, desk, .. } = durable_desk(None, None);
    let killed =
        Dying::new(port(&desk), |save| begin_key(save).is_some_and(|key| key.ends_with(":1:1")));
    collect(
        scenario(clock.clone(), false, "run-", &World::default())
            .run(INPUT, durable_options(killed)),
    );
    clock.set(clock.now() + LEASE_MS);
    let ready = block_on(desk.resume_options("run-1", None)).expect("read");
    let ResumeReadiness::Ready { resume, approvals, durable: Some(durable), .. } = ready else {
        panic!("ready")
    };
    let mut options = durable_options(durable);
    options.context = Arc::new(());
    let recovered = collect(
        scenario(clock, false, "rec-", &World::default()).resume(&resume, approvals, options),
    );
    let asked = interrupts(&recovered);
    assert_eq!(asked.len(), 1);
    let request = requests(&asked).remove(0);
    assert_eq!(
        serde_json::to_value(&request.outcome_unknown).expect("JSON"),
        json!({ "key": "run-1:1:1" })
    );
    let mut with_asker = recording();
    with_asker.asker = Some("alice".to_owned());
    block_on(desk.record(&asked, &with_asker)).expect("recorded");
    let read =
        serde_json::to_value(block_on(desk.get(&request.request_id)).expect("read")).expect("JSON");
    assert_eq!(
        [&read["outcomeUnknown"], &read["assignees"], &read["status"]],
        [&json!({ "key": "run-1:1:1" }), &json!(["editor"]), &json!("pending")]
    );
    let edited = json!({ "answer": "approved", "input": { "id": "x" } });
    let outcome = block_on(desk.answer(&request.request_id, answer("editor", edited))).expect("ok");
    assert_eq!(serde_json::to_value(outcome).expect("JSON"), json!({ "kind": "invalid" }));
    let status = block_on(desk.get(&request.request_id)).expect("read").map(|r| r.status);
    assert_eq!(serde_json::to_value(status).expect("JSON"), "pending");
    let outcome = block_on(
        desk.answer(&request.request_id, answer("editor", json!({ "answer": "approved" }))),
    )
    .expect("ok");
    let outcome = serde_json::to_value(outcome).expect("JSON");
    assert_eq!(
        [&outcome["kind"], &outcome["record"]["status"], &outcome["record"]["outcomeUnknown"]],
        [&json!("ok"), &json!("approved"), &json!({ "key": "run-1:1:1" })]
    );
}

/// FR-DU6: given a desk with runs: an interrupted record whose requests have no approval record; an ended record with RunEnd { stopReason: 'end', output }; an interrupted run acquired by resumeOptions, then released; a recovered run acquired, then released, when resumeOptions reads the first two; release is called on the last two, then the first gives { ready: false, reason: 'unrecorded', requests }, the run's interrupt events rebuilt from the record, and resumes nothing as denied; after record with them, resumeOptions lists them as pending. The second gives { ready: false, reason: 'ended', end } with that output. The released interrupted run reads interrupted again; the released recovered run keeps running and reads stranded
#[test]
fn unrecorded_ended_and_released_runs() {
    let Durable { clock, runs, desk, .. } = durable_desk(None, None);
    let agent = scenario(clock.clone(), true, "run-", &World::default());
    let events = collect(agent.run(INPUT, durable_options(port(&desk))));
    let run_id = run_id_of(&events);
    let unrecorded = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Unrecorded { requests: rebuilt } = &unrecorded else {
        panic!("unrecorded: {}", readiness_json(&unrecorded))
    };
    assert_eq!(*rebuilt, interrupts(&events));
    block_on(desk.record(rebuilt, &recording())).expect("recorded");
    let request_id = requests(&events).remove(0).request_id;
    let waiting = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Pending { pending } = &waiting else { panic!("pending") };
    assert_eq!(
        pending.iter().map(|r| r.request_id.clone()).collect::<Vec<_>>(),
        [request_id.clone()]
    );

    let plain = support::scripted_agent(vec![], vec![text_turn("Done.")], "plain-");
    let ended = collect(plain.run("Hello.", durable_options(port(&desk))));
    assert_eq!(stop_reason_of(&ended), Some(StopReason::End));
    let read = block_on(desk.resume_options(&run_id_of(&ended), None)).expect("read");
    assert_eq!(
        readiness_json(&read),
        json!({ "ready": false, "reason": "ended", "end": { "stopReason": "end", "output": "Done." } })
    );

    block_on(desk.answer(&request_id, answer("editor", json!({ "answer": "approved" }))))
        .expect("ok");
    let acquired = block_on(desk.resume_options(&run_id, None)).expect("read");
    let ResumeReadiness::Ready { version, .. } = &acquired else { panic!("ready") };
    block_on(desk.release(&run_id, *version)).expect("released");
    let released = load(&runs, &run_id).expect("a record");
    assert_eq!(run_status(&released, clock.now()), RunStatus::Interrupted);

    let killed = Dying::new(port(&desk), |save| {
        matches!(save, Save::Checkpoint { point: CheckpointPoint::Reply, .. })
    });
    collect(
        scenario(clock.clone(), false, "kill-", &World::default())
            .run(INPUT, durable_options(killed)),
    );
    clock.set(clock.now() + LEASE_MS);
    let recovered = block_on(desk.resume_options("kill-1", None)).expect("read");
    let ResumeReadiness::Ready { version, .. } = &recovered else { panic!("ready") };
    block_on(desk.release("kill-1", *version)).expect("released");
    let stranded = load(&runs, "kill-1").expect("a record");
    assert_eq!(stranded.status, RecordStatus::Running);
    assert_eq!(run_status(&stranded, clock.now()), RunStatus::Stranded);
}

/// FR-DU7: given a desk with runs; the interrupt events of a run started without durable; the recorded events of a durable run, recorded again after that run was resumed and ended, when record is called with each, then the first throws LugosConfigError and writes no approval record. The late recording throws nothing and changes no record (put gives conflict)
#[test]
fn recording_a_loose_run_or_recording_late() {
    let Durable { clock, approvals, desk, .. } = durable_desk(None, None);
    let loose = collect(
        scenario(clock.clone(), true, "loose-", &World::default())
            .run(INPUT, RunOptions::default()),
    );
    let loose_asked = interrupts(&loose);
    assert_eq!(loose_asked.len(), 1);
    let error = block_on(desk.record(&loose_asked, &recording())).expect_err("refused");
    assert!(is_config_error(&error), "{error}");
    assert_eq!(block_on(approvals.for_run("loose-1")).expect("read"), []);

    let events = collect(
        scenario(clock.clone(), true, "run-", &World::default())
            .run(INPUT, durable_options(port(&desk))),
    );
    let asked = interrupts(&events);
    block_on(desk.record(&asked, &recording())).expect("recorded");
    let request_id = requests(&asked).remove(0).request_id;
    block_on(desk.answer(&request_id, answer("editor", json!({ "answer": "approved" }))))
        .expect("ok");
    let ready = block_on(desk.resume_options(&run_id_of(&events), None)).expect("read");
    let ResumeReadiness::Ready { resume, approvals: answers, durable: Some(durable), .. } = ready
    else {
        panic!("ready")
    };
    let again = scenario(clock, true, "again-", &World::default());
    let resumed = collect(again.resume(&resume, answers, durable_options(durable)));
    assert_eq!(stop_reason_of(&resumed), Some(StopReason::End));
    let before = block_on(approvals.for_run(&run_id_of(&events))).expect("read");
    let writes = block_on(desk.record(&asked, &recording())).expect("recorded");
    assert!(matches!(writes.as_slice(), [ApprovalWrite::Conflict(_)]));
    assert_eq!(block_on(approvals.for_run(&run_id_of(&events))).expect("read"), before);
}
