// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/recover-a-run-after-a-crash.test.ts
//!
//! Task: make a run survive the death of its process. A desk created with `runs` keeps each run's
//! record in a `RunStore` under a lease; once the lease expires, another process takes the run
//! over. A tool call that was executing when the process died has an unknown outcome: a human
//! decides, and an approved retry sends the same idempotency key.

mod support;

use futures::executor::{LocalPool, block_on};
use futures::task::LocalSpawnExt;
use futures::{FutureExt, StreamExt, future};
use lugos_core::{
    AgentEvent, BoxError, Clock, Effect, RunOptions, RunResult, RunStore, SavePort, StopReason,
    Tool, ToolContext, ToolOutput, ToolSpec,
};
use lugos_hitl::{
    ApprovalDesk, DeskOptions, DurableRuns, MemoryApprovalStore, MemoryRunStore, RecordOptions,
    ResumeReadiness, RunStatus, create_approvals, memory_approval_store, memory_run_store,
    run_status,
};
use lugos_testing::sequential_ids;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{
    MovableClock, agent, answer, collect, from_json, interrupts, is_config_error, readiness_json,
    requests, turn,
};

const LEASE_MS: u64 = 30_000;
const DAY: u64 = 86_400_000;

/// What the outside world saw: the idempotency key of each payment the service received.
type Payments = Arc<Mutex<Vec<String>>>;

/// A payment tool; `hang` makes its execution never return, as when the process dies while the
/// payment service is being called.
struct Pay {
    payments: Payments,
    hang: bool,
    approval: bool,
}

impl Tool for Pay {
    fn spec(&self) -> ToolSpec {
        from_json(json!({
            "name": "pay",
            "description": "Pays a supplier invoice.",
            "inputSchema": { "type": "object", "properties": { "invoice": { "type": "string" } } },
        }))
    }

    fn effect(&self) -> Effect {
        Effect::Write
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> futures::future::BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(self.approval)).boxed()
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext,
    ) -> futures::future::BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.payments.lock().expect("unpoisoned").push(ctx.idempotency_key);
        if self.hang {
            future::pending().boxed()
        } else {
            future::ready(Ok(ToolOutput::Value(json!("paid")))).boxed()
        }
    }
}

fn pay_turn(invoice: &str) -> Vec<lugos_core::ModelStreamPart> {
    let input = json!({ "invoice": invoice }).to_string();
    turn(json!([
        { "type": "tool-call", "callId": "call-1", "name": "pay", "input": input },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))
}

fn done_turn() -> Vec<lugos_core::ModelStreamPart> {
    turn(json!([
        { "type": "text-delta", "delta": "Invoice F-7 is paid." },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))
}

/// The agent each process builds at start-up; only its model's script and the tool differ.
fn payer(
    payments: &Payments,
    hang: bool,
    approval: bool,
    turns: Vec<Vec<lugos_core::ModelStreamPart>>,
) -> lugos_core::Agent {
    let pay = Arc::new(Pay { payments: payments.clone(), hang, approval });
    agent("payer", vec![pay], Arc::new(lugos_testing::fake_model(turns)), 4, "pay-")
}

fn durable_desk(
    clock: Arc<dyn Clock>,
    store: Arc<MemoryApprovalStore>,
    runs: Arc<MemoryRunStore>,
    lease_ms: u64,
) -> Result<ApprovalDesk, lugos_core::LugosError> {
    let mut options = DeskOptions::new(store, clock);
    options.runs =
        Some(DurableRuns { store: runs, ids: Arc::new(sequential_ids("lease-")), lease_ms });
    create_approvals(options)
}

fn durable(port: Arc<dyn SavePort>) -> RunOptions {
    let mut options = RunOptions::default();
    options.durable = Some(port);
    options
}

fn recording() -> RecordOptions {
    RecordOptions::new(["accounting"], DAY)
}

/// given a durable run whose process died while paying, when another process resumes it after
/// the lease, then the payment is an unknown-outcome request; once approved the run pays again
/// with the same idempotency key and ends, and the run then reads as ended
#[test]
fn a_run_that_died_while_paying() {
    let clock = MovableClock::new(1_000);
    let (store, runs) = (Arc::new(memory_approval_store()), Arc::new(memory_run_store()));
    let payments = Payments::default();

    // Process 1 starts the run durable, and dies during the payment: its run never returns.
    let first = durable_desk(clock.clone(), store.clone(), runs.clone(), LEASE_MS).expect("a desk");
    let dying = payer(&payments, true, false, vec![pay_turn("F-7")]);
    let handle =
        dying.run("Pay invoice F-7.", durable(first.durable_run().expect("runs"))).expect("starts");
    let mut process = LocalPool::new();
    process.spawner().spawn_local(handle.for_each(|_| future::ready(()))).expect("spawned");
    process.run_until_stalled();
    assert_eq!(*payments.lock().expect("unpoisoned"), ["pay-1:1:0"]);
    let held = block_on(first.resume_options("pay-1", None)).expect("read");
    assert_eq!(readiness_json(&held), json!({ "ready": false, "reason": "claimed" }));

    // Process 2, once the lease has expired, takes the run over.
    clock.set(1_000 + LEASE_MS);
    let desk = durable_desk(clock.clone(), store, runs, LEASE_MS).expect("a desk");
    // A durable desk's ready answer always carries the run's save port, to pass as `durable`.
    let taken = block_on(desk.resume_options("pay-1", None)).expect("read");
    let ResumeReadiness::Ready { resume, approvals, durable: Some(port), .. } = taken else {
        panic!("ready")
    };
    let agent = payer(&payments, false, false, vec![done_turn(), done_turn()]);
    let recovered = collect(agent.resume(&resume, approvals, durable(port)));
    // Nobody knows whether the payment went through: a human decides, nothing is paid twice.
    let unknown = requests(&recovered).remove(0);
    assert_eq!(
        serde_json::to_value(&unknown.outcome_unknown).expect("JSON"),
        json!({ "key": "pay-1:1:0" })
    );
    assert_eq!(*payments.lock().expect("unpoisoned"), ["pay-1:1:0"]);

    // The human checks with the payment service, which has no payment for that key, and approves.
    block_on(desk.record(&recovered, &recording())).expect("recorded");
    let request = block_on(desk.queue("accounting")).expect("queued").remove(0);
    assert_eq!(request.tool_name.as_deref(), Some("pay"));
    assert_eq!(
        serde_json::to_value(&request.outcome_unknown).expect("JSON"),
        json!({ "key": "pay-1:1:0" })
    );
    // The retry must send what the first attempt sent, so an edited input is refused.
    let edited = answer("cleo", json!({ "answer": "approved", "input": { "invoice": "F-8" } }));
    let outcome = block_on(desk.answer(&request.request_id, edited)).expect("ok");
    assert_eq!(serde_json::to_value(outcome).expect("JSON"), json!({ "kind": "invalid" }));
    block_on(desk.answer(&request.request_id, answer("cleo", json!({ "answer": "approved" }))))
        .expect("ok");
    let ready = block_on(desk.resume_options("pay-1", None)).expect("read");
    let ResumeReadiness::Ready { resume, approvals, durable: Some(port), .. } = ready else {
        panic!("ready")
    };
    let result = RunResult::from_events(&collect(agent.resume(&resume, approvals, durable(port))));
    assert_eq!(
        (result.stop_reason, result.output),
        (Some(StopReason::End), Some(json!("Invoice F-7 is paid.")))
    );
    // The service received the same key twice, so it pays at most once.
    assert_eq!(*payments.lock().expect("unpoisoned"), ["pay-1:1:0", "pay-1:1:0"]);
    let ended = block_on(desk.resume_options("pay-1", None)).expect("read");
    assert_eq!(
        readiness_json(&ended),
        json!({ "ready": false, "reason": "ended", "end": { "stopReason": "end", "output": "Invoice F-7 is paid." } })
    );
}

/// given a durable run that paused for approval and whose process died before recording it, when
/// resumeOptions is called, then it answers unrecorded with the interrupt events to record, and
/// never resumes the request as denied
#[test]
fn a_run_that_died_before_recording() {
    let runs = Arc::new(memory_run_store());
    let desk =
        durable_desk(MovableClock::new(1_000), Arc::new(memory_approval_store()), runs, LEASE_MS)
            .expect("a desk");
    let agent = payer(&Payments::default(), false, true, vec![pay_turn("F-9")]);
    let events = collect(agent.run("Pay invoice F-9.", durable(desk.durable_run().expect("runs"))));
    let readiness = block_on(desk.resume_options("pay-1", None)).expect("read");
    let ResumeReadiness::Unrecorded { requests: paused } = &readiness else { panic!("unrecorded") };
    assert_eq!(*paused, interrupts(&events));
    block_on(desk.record(paused, &recording())).expect("recorded");
    let waiting = block_on(desk.resume_options("pay-1", None)).expect("read");
    let ResumeReadiness::Pending { pending } = &waiting else { panic!("pending") };
    let pending = serde_json::to_value(pending).expect("JSON");
    assert_eq!(
        [&pending[0]["toolName"], &pending[0]["status"]],
        [&json!("pay"), &json!("pending")]
    );
}

/// given a durable desk, when it is misconfigured or given a run started without durable, then it
/// throws LugosConfigError
#[test]
fn a_misconfigured_desk_or_a_loose_run() {
    let store = Arc::new(memory_approval_store());
    // A `u64` lease length rules out the reference's negative, fractional and NaN lengths.
    let zero = durable_desk(MovableClock::new(0), store.clone(), Arc::new(memory_run_store()), 0);
    assert_eq!(zero.err().map(|error| error.code), Some(lugos_core::ErrorCode::ConfigInvalid));
    let desk =
        durable_desk(MovableClock::new(0), store, Arc::new(memory_run_store()), 1).expect("a desk");
    let loose = collect(
        payer(&Payments::default(), false, true, vec![pay_turn("F-1")])
            .run("Pay.", RunOptions::default()),
    );
    let error = block_on(desk.record(&loose, &recording())).expect_err("refused");
    assert!(is_config_error(&error), "{error}");
}

/// given one save port passed to two runs, when the second run starts, then its save is lost and it
/// ends with run.error lease_lost before any tool call
#[test]
fn one_port_for_two_runs() {
    let desk = durable_desk(
        MovableClock::new(0),
        Arc::new(memory_approval_store()),
        Arc::new(memory_run_store()),
        LEASE_MS,
    )
    .expect("a desk");
    let payments = Payments::default();
    let agent = payer(&payments, false, true, vec![pay_turn("F-1"), pay_turn("F-2")]);
    let port = desk.durable_run().expect("runs"); // one port per run: this one is used twice by mistake
    collect(agent.run("Pay F-1.", durable(port.clone())));
    let second = collect(agent.run("Pay F-2.", durable(port)));
    let Some(AgentEvent::RunError { error }) = second.last() else { panic!("no run.error") };
    assert_eq!(error.code.as_deref(), Some("lease_lost"));
    assert!(payments.lock().expect("unpoisoned").is_empty());
}

/// given a durable run answered and claimed whose resume could not start, when the claim is
/// released at its version, then it reads interrupted and can be claimed again; a stale release,
/// another agent and runAgent change nothing
#[test]
fn a_released_durable_claim() {
    let runs = Arc::new(memory_run_store());
    let desk = durable_desk(
        MovableClock::new(1_000),
        Arc::new(memory_approval_store()),
        runs.clone(),
        LEASE_MS,
    )
    .expect("a desk");
    let agent = payer(&Payments::default(), false, true, vec![pay_turn("F-3")]);
    let events = collect(agent.run("Pay invoice F-3.", durable(desk.durable_run().expect("runs"))));
    let writes = block_on(desk.record(&events, &recording())).expect("recorded");
    let Some(lugos_core::ApprovalWrite::Ok(write)) = writes.first() else { panic!("written") };
    block_on(desk.answer(&write.request_id, answer("cleo", json!({ "answer": "approved" }))))
        .expect("ok");
    // A server routes the resume to the run's own agent; any other agent learns nothing.
    assert_eq!(block_on(desk.run_agent("pay-1")).expect("read").as_deref(), Some("payer"));
    let other = block_on(desk.resume_options("pay-1", Some("billing"))).expect("read");
    assert_eq!(readiness_json(&other), json!({ "ready": false, "reason": "missing" }));
    let claimed = block_on(desk.resume_options("pay-1", Some("payer"))).expect("read");
    let ResumeReadiness::Ready { version, approvals, .. } = &claimed else { panic!("ready") };
    // Say agent.run threw here: nothing ran. A stale version gives nothing back.
    block_on(desk.release("pay-1", version - 1)).expect("released");
    let still = block_on(desk.resume_options("pay-1", None)).expect("read");
    assert_eq!(readiness_json(&still), json!({ "ready": false, "reason": "claimed" }));
    block_on(desk.release("pay-1", *version)).expect("released");
    let record = block_on(runs.load("pay-1")).expect("loaded").expect("a record");
    assert_eq!(run_status(&record, 1_000), RunStatus::Interrupted);
    let again = block_on(desk.resume_options("pay-1", None)).expect("read");
    let ResumeReadiness::Ready { approvals: again, .. } = &again else { panic!("ready") };
    assert_eq!(again, approvals);
}
