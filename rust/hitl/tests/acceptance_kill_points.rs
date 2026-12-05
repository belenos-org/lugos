// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/acceptance/kill-points.test.ts
//!
//! The outer acceptance checks of M5 (ADR 0008, section 11): a run killed or paused at every
//! boundary of the scenario is recovered by a second process through the desk, with at most one
//! execution per idempotency key and per approval. A killed process is a run left pending on a
//! `LocalPool` that is never polled again; a paused one is polled again once woken.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, Clock, Conversation, RunHandle, RunOptions};
use lugos_hitl::{
    AnswerOutcome, ApprovalDesk, DeskOptions, DurableRuns, RecordOptions, ResumeReadiness,
    create_approvals,
};
use lugos_testing::sequential_ids;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use support::kill_points::{
    AGENT, ANSWER, Background, Boundary, Database, Execution, INPUT, Process, Stop, THREAD, World,
    exchanges_of, json_database, outcome_of, read_record, record_text, recorded_runs,
    scenario_agent, start_process, summed_usage,
};
use support::{MovableClock, answer as answer_input, readiness_json, requests};

const LEASE_MS: u64 = 1_000;

fn recording() -> RecordOptions {
    RecordOptions::new(["editor"], 600_000)
}

fn uncrashed_outcome() -> Value {
    json!({ "stopReason": "end", "output": ANSWER })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sweep {
    Approved,
    Denied,
}

/// One test world: the JSON database, the world outside, the clock, and every execution.
struct Setting {
    db: Arc<Database>,
    world: Arc<World>,
    clock: Arc<MovableClock>,
    executions: Vec<Execution>,
    publish_needs_approval: bool,
    /// Unknown-outcome requests answered approved, and denied.
    unknown_approved: usize,
    unknown_denied: usize,
    processes: usize,
    background: Background,
}

fn setting(publish_needs_approval: bool) -> Setting {
    Setting {
        db: json_database(),
        world: Arc::default(),
        clock: MovableClock::new(0),
        executions: Vec::new(),
        publish_needs_approval,
        unknown_approved: 0,
        unknown_denied: 0,
        processes: 0,
        background: Background::default(),
    }
}

/// A process with its own agent ids (`p<n>-`), lease ids (`p<n>-lease-`) and desk.
struct Proc {
    number: usize,
    process: Process,
    desk: Arc<ApprovalDesk>,
    agent: lugos_core::Agent,
}

fn process_in(world: &mut Setting, stop: Option<Stop>) -> Proc {
    world.processes += 1;
    let number = world.processes;
    let process = start_process(&world.db, &world.world, stop);
    let mut options = DeskOptions::new(process.approvals(), world.clock.clone());
    options.runs = Some(DurableRuns {
        store: process.runs(),
        ids: Arc::new(sequential_ids(&format!("p{number}-lease-"))),
        lease_ms: LEASE_MS,
    });
    let desk = Arc::new(create_approvals(options).expect("a valid desk"));
    let ids = Arc::new(sequential_ids(&format!("p{number}-")));
    let agent = scenario_agent(&process, world.clock.clone(), ids, world.publish_needs_approval);
    Proc { number, process, desk, agent }
}

/// Runs `handle` in the background, as one more execution of the world.
fn consume(world: &mut Setting, handle: RunHandle) -> Execution {
    let execution = world.background.consume(handle);
    world.executions.push(execution.clone());
    execution
}

/// Runs the background until it stalls; the execution must have ended.
fn done(world: &Setting, execution: &Execution) -> Vec<AgentEvent> {
    world.background.run_until_stalled();
    assert!(execution.done(), "the execution did not end");
    execution.events()
}

/// Runs the background until it stalls: true when the process halted, false when the run ended.
fn until_end_or_halt(world: &Setting, execution: &Execution, process: &Process) -> bool {
    world.background.run_until_stalled();
    assert!(execution.done() || process.halted(), "the run neither ended nor halted");
    !execution.done()
}

/// Starts the scenario's new run in a process; its run id is `p<n>-1`.
fn new_run(world: &mut Setting, proc: &Proc) -> (String, Execution) {
    let port = proc.desk.durable_run().expect("a desk with runs");
    let mut options = RunOptions::default();
    options.conversation =
        Some(Conversation::new(proc.process.conversations(), Some(THREAD.to_owned())));
    options.durable = Some(proc.process.durable(port));
    let handle = proc.agent.run(INPUT, options).expect("the run starts");
    (format!("p{}-1", proc.number), consume(world, handle))
}

fn interrupts_of(events: &[AgentEvent]) -> Vec<AgentEvent> {
    events.iter().filter(|event| matches!(event, AgentEvent::Interrupt { .. })).cloned().collect()
}

/// A request to answer: its id, and whether it asks about an unknown outcome.
type Asked = (String, bool);

fn asked_of(events: &[AgentEvent]) -> Vec<Asked> {
    requests(events)
        .into_iter()
        .map(|request| (request.request_id, request.outcome_unknown.is_some()))
        .collect()
}

/// Answers recorded requests: tool approvals approved, unknown outcomes as the sweep says.
fn answer(world: &mut Setting, proc: &Proc, records: &[Asked], sweep: Sweep) {
    for (request_id, unknown) in records {
        let decision = if *unknown { sweep } else { Sweep::Approved };
        match (*unknown, decision) {
            (true, Sweep::Approved) => world.unknown_approved += 1,
            (true, Sweep::Denied) => world.unknown_denied += 1,
            _ => {}
        }
        let input = match decision {
            Sweep::Approved => answer_input("editor", json!({ "answer": "approved" })),
            Sweep::Denied => answer_input(
                "editor",
                json!({ "answer": "denied", "reason": "Check the site first." }),
            ),
        };
        let answered = block_on(proc.desk.answer(request_id, input)).expect("answered");
        assert!(matches!(answered, AnswerOutcome::Ok { .. }), "{answered:?}");
    }
}

fn resume_options(proc: &Proc, run_id: &str) -> ResumeReadiness {
    block_on(proc.desk.resume_options(run_id, Some(AGENT))).expect("read")
}

fn record(proc: &Proc, events: &[AgentEvent]) {
    block_on(proc.desk.record(events, &recording())).expect("recorded");
}

/// Resumes a ready run in `proc`, in the background.
fn resume_ready(world: &mut Setting, proc: &Proc, ready: ResumeReadiness) -> Execution {
    let ResumeReadiness::Ready { resume, approvals, durable, .. } = ready else {
        panic!("not ready: {}", readiness_json(&ready))
    };
    let mut options = RunOptions::default();
    options.durable = Some(proc.process.durable(durable.expect("a durable run")));
    options.conversation = Some(Conversation::new(proc.process.conversations(), None));
    let handle = proc.agent.resume(&resume, approvals, options).expect("the run resumes");
    consume(world, handle)
}

/// How the second process read the run's outcome.
struct End {
    run_id: String,
    outcome: Value,
    read: &'static str,
}

/// The second process: acts on `desk.resume_options` until the run ends, as ADR 0008, section
/// 11, says. Returns the run's id (a restarted run has a new one), its outcome and how it was read.
fn recover(world: &mut Setting, proc: &Proc, first: &str, sweep: Sweep) -> End {
    let mut run_id = first.to_owned();
    for _ in 0..8 {
        match resume_options(proc, &run_id) {
            ready @ ResumeReadiness::Ready { .. } => {
                let execution = resume_ready(world, proc, ready);
                let events = done(world, &execution);
                let asked = interrupts_of(&events);
                if asked.is_empty() {
                    return End { run_id, outcome: outcome_of(&events), read: "run" };
                }
                record(proc, &asked);
                answer(world, proc, &asked_of(&asked), sweep);
            }
            ResumeReadiness::Pending { pending } => {
                let asked: Vec<Asked> = pending
                    .into_iter()
                    .map(|record| (record.request_id, record.outcome_unknown.is_some()))
                    .collect();
                answer(world, proc, &asked, sweep);
            }
            ResumeReadiness::Ended { end } => {
                return End { run_id, outcome: json!(end), read: "ended" };
            }
            ResumeReadiness::Unrecorded { requests } => record(proc, &requests),
            ResumeReadiness::Missing => {
                let (restarted, execution) = new_run(world, proc);
                run_id = restarted;
                let events = done(world, &execution);
                let asked = interrupts_of(&events);
                if asked.is_empty() {
                    return End { run_id, outcome: outcome_of(&events), read: "restarted" };
                }
                record(proc, &asked);
                answer(world, proc, &asked_of(&asked), sweep);
            }
            other => {
                panic!("the second process could not resume {run_id}: {}", readiness_json(&other))
            }
        }
    }
    panic!("run {run_id} did not end")
}

/// Moves the clock to the expiry of the run's lease, if it holds one.
fn expire(world: &Setting, run_id: &str) {
    let expires_at =
        read_record(&world.db, run_id).and_then(|record| record["lease"]["expiresAt"].as_u64());
    if let Some(expires_at) = expires_at {
        world.clock.set(world.clock.now().max(expires_at));
    }
}

/// Where a process stopped, for assertion messages.
fn stopped_at(proc: &Proc, label: &str) -> String {
    let boundaries = proc.process.boundaries();
    let last = boundaries.last();
    format!("{label} ({} {})", last.map_or("", |b| b.side), last.map_or("", |b| b.port.as_str()))
}

/// The first process of the plain or interrupting scenario: the run, and its recording.
struct First {
    proc: Proc,
    run_id: String,
    run: Execution,
    halted: bool,
}

fn first_process(world: &mut Setting, stop: Option<Stop>) -> First {
    let proc = process_in(world, stop);
    let (run_id, run) = new_run(world, &proc);
    let halted = until_end_or_halt(world, &run, &proc.process);
    if !halted && world.publish_needs_approval {
        let (desk, events) = (Arc::clone(&proc.desk), interrupts_of(&run.events()));
        let recorded = world.background.spawn(async move {
            desk.record(&events, &recording()).await.expect("recorded");
        });
        world.background.run_until_stalled();
        let late = !recorded.load(Ordering::SeqCst);
        return First { proc, run_id, run, halted: late };
    }
    First { proc, run_id, run, halted }
}

/// The boundaries of an uncrashed first process, and the uncrashed usage.
fn uncrashed(publish_needs_approval: bool) -> (Vec<Boundary>, (u64, u64, bool)) {
    let mut world = setting(publish_needs_approval);
    let first = first_process(&mut world, None);
    assert!(!first.halted);
    let second = process_in(&mut world, None);
    let end = recover(&mut world, &second, &first.run_id, Sweep::Approved);
    assert_eq!(end.outcome, uncrashed_outcome());
    (first.proc.process.boundaries(), summed_usage(&world.executions))
}

/// Every command type the plain scenario issues but `emit` (FR-KP1).
const COMMANDS: [&str; 6] =
    ["call-model", "consult", "run-tools", "load-conversation", "append-conversation", "save"];

/// The boundaries hold each of `commands`, and the before and after of each of `points`.
fn expect_kill_points(boundaries: &[Boundary], points: &[&str], commands: &[&str]) {
    let issued: BTreeSet<&str> = boundaries.iter().map(|boundary| boundary.command).collect();
    for command in commands {
        assert!(issued.contains(command), "{command}");
    }
    for port in points {
        for side in ["before", "after"] {
            assert!(
                boundaries.iter().any(|boundary| boundary.port == *port && boundary.side == side),
                "{side} {port}"
            );
        }
    }
}

/// FR-KP1: given the scenario with the harness and a desk with runs; N the number of boundaries
/// of the uncrashed run, when for each n from 1 to N, killAt(n) kills the first process, the clock
/// passes expiresAt, and a second process acts on desk.resumeOptions as ADR 0008, section 11,
/// says, answering any unknown-outcome request approved (one sweep) or denied (another), then
/// every command type the scenario issues but emit, and the before and after boundaries of every
/// save and of publish's execute, are among the kill points; for every n: at most one effect per
/// key; publish.execute at most once, or twice only after an approved unknown-outcome request; one
/// exchange for the run; the outcome equals the uncrashed outcome, read from the recovered run's
/// terminal event, from RunEnd when resumeOptions answered ended (nothing runs then), or from the
/// restarted run when it answered missing (no effect had happened); with a denied unknown outcome
/// the run still ends end after a model request holding tool_outcome_unknown; the usage summed
/// over all executions' usage events is at least the uncrashed run's and estimated exactly when a
/// model call was lost; the record ends ended; denyNetwork records 0 attempts
#[test]
fn a_run_killed_at_any_boundary_is_recovered() {
    let (boundaries, usage) = uncrashed(false);
    let saves: Vec<String> = ["created", "model", "reply", "begin", "settle", "end"]
        .iter()
        .map(|point| format!("save:{point}"))
        .collect();
    let mut points: Vec<&str> = saves.iter().map(String::as_str).collect();
    points.push("execute:publish");
    expect_kill_points(&boundaries, &points, &COMMANDS);
    let n_max = boundaries.len();

    for sweep in [Sweep::Approved, Sweep::Denied] {
        for n in 1..=n_max {
            let mut world = setting(false);
            let first = first_process(&mut world, Some(Stop::Kill(n)));
            assert!(first.halted, "n = {n}");
            let before = read_record(&world.db, &first.run_id);
            let effects_at_kill =
                world.world.published().len() + world.world.sent.lock().expect("unpoisoned").len();
            expire(&world, &first.run_id);
            let second = process_in(&mut world, None);
            let end = recover(&mut world, &second, &first.run_id, sweep);
            let at = stopped_at(&first.proc, &format!("{sweep:?}, n = {n}"));

            assert_eq!(end.outcome, uncrashed_outcome(), "{at}");
            if end.read == "restarted" {
                assert_eq!(before, None, "{at}");
                assert_eq!(effects_at_kill, 0, "{at}");
            }
            if end.read == "ended" {
                assert_eq!(world.executions.len(), 1, "{at}");
            }
            assert_eq!(world.world.effects(), vec![format!("{}:1:2", end.run_id)], "{at}");
            let published = world.world.published();
            assert!(published.len() <= 1 + world.unknown_approved, "{at}");
            let distinct: BTreeSet<&String> = published.iter().collect();
            assert_eq!(distinct.len(), published.len().min(1), "{at}");
            assert_eq!(exchanges_of(&world.db), vec![end.run_id.clone()], "{at}");
            if world.unknown_denied > 0 {
                assert!(world.world.model_saw("tool_outcome_unknown"), "{at}");
            }
            let summed = summed_usage(&world.executions);
            assert!(summed.0 >= usage.0, "{at}");
            assert!(summed.1 >= usage.1, "{at}");
            let lost = before.as_ref().is_some_and(|record| {
                record["status"] == "running" && record["state"]["saved"]["point"] == "model"
            });
            assert_eq!(summed.2, lost, "{at}");
            let ended = read_record(&world.db, &end.run_id).map(|record| record["status"].clone());
            assert_eq!(ended, Some(json!("ended")), "{at}");
        }
    }
}

/// FR-KP4: given the interrupting variant (publish needs approval) with the harness, when for
/// each kill point of the first process, before and after the interrupt save and before and after
/// the recording, the second process acts on resumeOptions, then when the interrupt was saved but
/// not recorded, resumeOptions answers unrecorded with the run's requests; once recorded and
/// answered approved, the run ends with the uncrashed outcome and publish.execute ran once. No
/// request was resumed as denied without a human answer
#[test]
fn an_interrupting_run_killed_before_its_recording_is_recorded_then_resumed() {
    let (boundaries, _) = uncrashed(true);
    expect_kill_points(&boundaries, &["save:interrupt", "approvals.put"], &[]);
    let n_max = boundaries.len();

    for n in 1..=n_max {
        let mut world = setting(true);
        let first = first_process(&mut world, Some(Stop::Kill(n)));
        let at = stopped_at(&first.proc, &format!("n = {n}"));
        assert!(first.halted, "{at}");
        let before = read_record(&world.db, &first.run_id);
        let recorded = recorded_runs(&world.db).contains(&first.run_id);
        expire(&world, &first.run_id);
        let second = process_in(&mut world, None);
        if let Some(before) = before.as_ref().filter(|record| record["status"] == "interrupted") {
            if !recorded {
                let read = resume_options(&second, &first.run_id);
                let ResumeReadiness::Unrecorded { requests: asked } = read else {
                    panic!("{at}: {}", readiness_json(&read))
                };
                let ids: Vec<String> =
                    requests(&asked).into_iter().map(|request| request.request_id).collect();
                let expected: Vec<String> = before["state"]["approvals"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|request| request["requestId"].as_str().unwrap_or("").to_owned())
                    .collect();
                assert_eq!(ids, expected, "{at}");
            }
        }
        let end = recover(&mut world, &second, &first.run_id, Sweep::Approved);
        assert_eq!(end.outcome, uncrashed_outcome(), "{at}");
        assert_eq!(world.world.published().len(), 1, "{at}");
        assert!(!world.world.model_saw("\"code\":\"denied\""), "{at}");
        assert_eq!(exchanges_of(&world.db).len(), 1, "{at}");
    }
}

/// FR-KP5: given the scenario with the harness, when for each boundary n, pauseAt(n) pauses the
/// first process (that call and every later port call of it); the clock passes the expiresAt of
/// its last applied save; the second process acts on desk.resumeOptions as in FR-KP1, answering
/// unknown-outcome requests approved (one sweep) or denied (another), and runs to its end; then
/// the first process wakes, then paused before its created save was applied: two independent
/// runs, at most one effect per key and one exchange per runId. Paused after its end save was
/// applied: the woken process ends with the same outcome and saves nothing. Otherwise: the woken
/// process ends with run.error lease_lost and saves nothing more; the fake service holds at most
/// one effect per key; publish.execute ran at most once without an approved unknown-outcome
/// request; the conversation holds one exchange; the record holds the second process's RunEnd
#[test]
fn a_paused_process_that_wakes_after_a_takeover_changes_nothing() {
    let n_max = uncrashed(false).0.len();

    for sweep in [Sweep::Approved, Sweep::Denied] {
        for n in 1..=n_max {
            let mut world = setting(false);
            let first = first_process(&mut world, Some(Stop::Pause(n)));
            let at = stopped_at(&first.proc, &format!("{sweep:?}, n = {n}"));
            assert!(first.halted, "{at}");
            let before = read_record(&world.db, &first.run_id);
            expire(&world, &first.run_id);
            let second = process_in(&mut world, None);
            let end = recover(&mut world, &second, &first.run_id, sweep);
            assert_eq!(end.outcome, uncrashed_outcome(), "{at}");
            let settled = record_text(&world.db, &end.run_id);
            let saves = || {
                first
                    .proc
                    .process
                    .boundaries()
                    .iter()
                    .filter(|boundary| boundary.command == "save" && boundary.side == "before")
                    .count()
            };
            let saves_before_waking = saves();

            first.proc.process.wake();
            let woken = done(&world, &first.run);
            let exchanges = exchanges_of(&world.db);

            match before {
                None => {
                    assert_eq!(end.read, "restarted", "{at}");
                    assert_eq!(outcome_of(&woken), uncrashed_outcome(), "{at}");
                    let mut keys =
                        vec![format!("{}:1:2", first.run_id), format!("{}:1:2", end.run_id)];
                    keys.sort();
                    assert_eq!(world.world.effects(), keys, "{at}");
                    let published = world.world.published();
                    let distinct: BTreeSet<&String> = published.iter().collect();
                    assert_eq!(distinct.len(), published.len(), "{at}");
                    let mut runs = vec![first.run_id.clone(), end.run_id.clone()];
                    runs.sort();
                    let mut held = exchanges;
                    held.sort();
                    assert_eq!(held, runs, "{at}");
                }
                Some(record) if record["status"] == "ended" => {
                    assert_eq!(end.read, "ended", "{at}");
                    assert_eq!(outcome_of(&woken), uncrashed_outcome(), "{at}");
                    assert_eq!(record_text(&world.db, &end.run_id), settled, "{at}");
                    assert_eq!(saves(), saves_before_waking, "{at}");
                }
                Some(_) => {
                    assert_eq!(outcome_of(&woken)["error"]["code"], "lease_lost", "{at}");
                    assert_eq!(record_text(&world.db, &end.run_id), settled, "{at}");
                    assert_eq!(world.world.effects(), vec![format!("{}:1:2", end.run_id)], "{at}");
                    assert!(world.world.published().len() <= 1 + world.unknown_approved, "{at}");
                    assert_eq!(exchanges, vec![end.run_id.clone()], "{at}");
                    let stored =
                        read_record(&world.db, &end.run_id).map(|record| record["end"].clone());
                    assert_eq!(stored, Some(uncrashed_outcome()), "{at}");
                }
            }
        }
    }
}

/// The run interrupted for publish's approval, recorded and answered approved.
fn approved_run() -> (Setting, String) {
    let mut world = setting(true);
    let first = first_process(&mut world, None);
    assert!(!first.halted);
    let helper = process_in(&mut world, None);
    let pending = match resume_options(&helper, &first.run_id) {
        ResumeReadiness::Pending { pending } => pending,
        _ => Vec::new(),
    };
    let asked: Vec<Asked> = pending
        .into_iter()
        .map(|record| (record.request_id, record.outcome_unknown.is_some()))
        .collect();
    answer(&mut world, &helper, &asked, Sweep::Approved);
    (world, first.run_id)
}

/// Resumes it in a new process; `offset` counts the boundaries of `resume_options`.
fn resume_in(world: &mut Setting, run_id: &str, stop: Option<Stop>) -> (Proc, Execution, usize) {
    let proc = process_in(world, stop);
    let ready = resume_options(&proc, run_id);
    assert!(
        matches!(ready, ResumeReadiness::Ready { .. }),
        "the approved run {run_id} is not ready: {}",
        readiness_json(&ready)
    );
    let offset = proc.process.boundaries().len();
    let execution = resume_ready(world, &proc, ready);
    (proc, execution, offset)
}

/// FR-LS1: given the resumed variant: publish needs approval; the run interrupts, is answered
/// approved and resumed through a desk with runs; the harness, when for each kill point n of the
/// resumed execution, the first process is killed; a second process calls desk.resumeOptions with
/// the clock before expiresAt, then at expiresAt, and acts on the answer, then when the end save
/// had been applied, both answers are ended, with the uncrashed outcome, and nothing runs.
/// Otherwise the answer before expiresAt is { ready: false, reason: 'claimed' }; at expiresAt it
/// is ready, with a lease whose owner is a new IdGen id and whose version is one more; the run
/// ends with the uncrashed outcome, publish.execute having run at most once per approval; a
/// further resumeOptions gives ended
#[test]
fn a_resumed_run_killed_at_any_boundary_is_taken_over_at_expiry() {
    let (mut reference, run_id) = approved_run();
    let (proc, execution, offset) = resume_in(&mut reference, &run_id, None);
    assert_eq!(outcome_of(&done(&reference, &execution)), uncrashed_outcome());
    let n_max = proc.process.boundaries().len() - offset;

    for n in 1..=n_max {
        let (mut world, run_id) = approved_run();
        let (proc, execution, _) = resume_in(&mut world, &run_id, Some(Stop::Kill(offset + n)));
        let at = stopped_at(&proc, &format!("n = {n}"));
        assert!(until_end_or_halt(&world, &execution, &proc.process), "{at}");
        let before = read_record(&world.db, &run_id).expect("a run record");
        let second = process_in(&mut world, None);
        if before["status"] == "ended" {
            let executions = world.executions.len();
            for later in [LEASE_MS - 1, LEASE_MS] {
                world.clock.set(world.clock.now() + later);
                let read = readiness_json(&resume_options(&second, &run_id));
                assert_eq!(read["reason"], "ended", "{at}");
                assert_eq!(read["end"], uncrashed_outcome(), "{at}");
            }
            assert_eq!(world.world.published().len(), 1, "{at}");
            assert_eq!(world.executions.len(), executions, "{at}");
            continue;
        }
        let expires_at = before["lease"]["expiresAt"].as_u64().expect("a lease");
        world.clock.set(expires_at - 1);
        let read = readiness_json(&resume_options(&second, &run_id));
        assert_eq!(read, json!({ "ready": false, "reason": "claimed" }), "{at}");
        world.clock.set(expires_at);
        let taken = resume_options(&second, &run_id);
        assert!(matches!(taken, ResumeReadiness::Ready { .. }), "{at}");
        let after = read_record(&world.db, &run_id).expect("a run record");
        let owner = after["lease"]["owner"].as_str().unwrap_or("");
        let prefix = format!("p{}-lease-", second.number);
        let id = owner.strip_prefix(&prefix).unwrap_or("");
        assert!(!id.is_empty() && id.chars().all(|c| c.is_ascii_digit()), "{at}: {owner}");
        assert_eq!(after["version"].as_u64(), before["version"].as_u64().map(|v| v + 1), "{at}");

        let recovery = resume_ready(&mut world, &second, taken);
        let events = done(&world, &recovery);
        let asked = interrupts_of(&events);
        let mut outcome = outcome_of(&events);
        if !asked.is_empty() {
            record(&second, &asked);
            answer(&mut world, &second, &asked_of(&asked), Sweep::Approved);
            outcome = recover(&mut world, &second, &run_id, Sweep::Approved).outcome;
        }
        assert_eq!(outcome, uncrashed_outcome(), "{at}");
        assert!(world.world.published().len() <= 1 + world.unknown_approved, "{at}");
        let read = readiness_json(&resume_options(&second, &run_id));
        assert_eq!(read["reason"], "ended", "{at}");
    }
}
