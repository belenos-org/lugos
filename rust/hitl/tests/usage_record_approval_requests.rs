// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/record-approval-requests.test.ts
//!
//! Task: when a run pauses, store what a reviewer needs to decide: the tool, its input and effect,
//! why it waits, who may answer and until when. This file shows every field of a record, a pause
//! asked by a middleware rather than a tool, and what happens when the same events are recorded
//! twice, as a retried webhook or queue message would do.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future;
use lugos_core::{
    AgentEvent, ApprovalStore, ApprovalWrite, BeforeModel, Decision, Effect, Middleware,
    RunOptions, StoredRun,
};
use lugos_hitl::{RecordOptions, ResumeReadiness, memory_approval_store};
use lugos_testing::{fake_model, fixed_clock};
use serde_json::json;
use std::sync::Arc;
use support::{Stub, agent, answer, collect, desk, interrupts, readiness_json, turn};

/// A run whose model asks for `save_note` (write) and `notify` (external) in one step, so it pauses
/// on both.
fn paused_run() -> Vec<AgentEvent> {
    let save_note = Stub::new("save_note")
        .described("Saves a note in the customer file.")
        .effect(Effect::Write);
    let notify = Stub::new("notify").described("Notifies.");
    let model = fake_model(vec![turn(json!([
        { "type": "tool-call", "callId": "call-1", "name": "save_note", "input": "{\"text\":\"Refunded.\"}" },
        { "type": "tool-call", "callId": "call-2", "name": "notify", "input": "{\"text\":\"Done.\"}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))]);
    let support =
        agent("support", vec![save_note.tool(), notify.tool()], Arc::new(model), 4, "sup-");
    collect(support.run("Note the refund and tell the customer.", RunOptions::default()))
}

fn record_of(write: &ApprovalWrite) -> serde_json::Value {
    match write {
        ApprovalWrite::Ok(record) | ApprovalWrite::Conflict(record) => {
            serde_json::to_value(record).expect("JSON")
        }
    }
}

/// FR-H1: given an agent interrupted for approval, when record stores it with assignees and a time
/// to live, then each request is pending with createdAt and expiresAt from the clock, and the run
/// state is stored once
#[test]
fn record_stores_each_request_and_the_run_state_once() {
    let store = Arc::new(memory_approval_store());
    let desk = desk(store.clone(), Arc::new(fixed_clock(5_000, 0)));
    let events = paused_run();
    let asked = interrupts(&events);
    assert_eq!(asked.len(), 2);
    let AgentEvent::Interrupt { request, state } = &asked[0] else { panic!("an interrupt") };

    let writes = block_on(desk.record(&events, &RecordOptions::new(["ana", "bob"], 60_000)))
        .expect("recorded");
    assert_eq!(
        record_of(&writes[0]),
        json!({
            "requestId": request.request_id, "runId": "sup-1", "callId": "call-1",
            "toolName": "save_note", "input": { "text": "Refunded." }, "effect": "write",
            "requestReason": "save_note needs approval", "assignees": ["ana", "bob"],
            "createdAt": 5_000, "expiresAt": 65_000, "status": "pending", "version": 0,
        })
    );
    let second = record_of(&writes[1]);
    assert_eq!(
        [&second["toolName"], &second["effect"], &second["status"]],
        [&json!("notify"), &json!("external"), &json!("pending")]
    );
    // The store also holds the state to resume from, written once for the two requests.
    let stored = block_on(store.load_run("sup-1")).expect("loaded");
    assert_eq!(stored, Some(StoredRun { state: (**state).clone(), version: 1, claimed: false }));
}

/// given events already recorded, when they are recorded again before and after the run is
/// claimed, as a retried webhook would, then each write is a conflict holding the first record, the
/// run state is not written again, and the claimed run cannot be resumed twice
#[test]
fn recording_again_conflicts_and_writes_nothing() {
    let store = Arc::new(memory_approval_store());
    let desk = desk(store.clone(), Arc::new(fixed_clock(5_000, 0)));
    let events = paused_run();
    let first = block_on(desk.record(&events, &RecordOptions::new(["ana"], 60_000))).expect("ok");

    let again = block_on(desk.record(&events, &RecordOptions::new(["bob"], 1))).expect("ok");
    let conflicts: Vec<_> = first
        .iter()
        .map(|write| match write {
            ApprovalWrite::Ok(record) | ApprovalWrite::Conflict(record) => {
                ApprovalWrite::Conflict(record.clone())
            }
        })
        .collect();
    assert_eq!(again, conflicts);
    let version = block_on(store.load_run("sup-1")).expect("loaded").map(|run| run.version);
    assert_eq!(version, Some(1));

    for write in &first {
        let ApprovalWrite::Ok(record) = write else { panic!("written") };
        block_on(desk.answer(&record.request_id, answer("ana", json!({ "answer": "approved" }))))
            .expect("answered");
    }
    let ready = block_on(desk.resume_options("sup-1", None)).expect("read");
    assert!(matches!(ready, ResumeReadiness::Ready { .. }), "{}", readiness_json(&ready));
    block_on(desk.record(&events, &RecordOptions::new(["ana"], 60_000))).expect("ok");
    let claimed = block_on(desk.resume_options("sup-1", None)).expect("read");
    assert_eq!(readiness_json(&claimed), json!({ "ready": false, "reason": "claimed" }));
}

/// given a middleware that pauses the run before a model call, when the pause is recorded, then its
/// record has the middleware reason and no tool call, input or effect
#[test]
fn a_middleware_pause_records_no_tool_call() {
    let mut middleware = Middleware::default();
    let pause: BeforeModel<()> = Arc::new(|_| {
        future::ready(Ok(Decision::Interrupt { reason: "Confirm first.".to_owned() })).boxed()
    });
    middleware.before_model = Some(pause);
    let mut options = lugos_core::AgentOptions::default();
    options.name = "support".to_owned();
    options.middleware = vec![middleware];
    options.ids = Some(Arc::new(lugos_testing::sequential_ids("mw-")));
    let paused = lugos_core::define_agent(
        Arc::new(fake_model(Vec::new())),
        lugos_core::Budget::new(4),
        options,
    )
    .expect("a valid agent");
    let desk = desk(Arc::new(memory_approval_store()), Arc::new(fixed_clock(0, 0)));
    let events = collect(paused.run("Hello.", RunOptions::default()));
    let writes = block_on(desk.record(&events, &RecordOptions::new(["ana"], 60_000))).expect("ok");
    let record = record_of(&writes[0]);
    assert_eq!(record["requestReason"], "Confirm first.");
    assert_eq!(record["status"], "pending");
    for field in ["callId", "toolName", "input", "effect"] {
        assert!(record.get(field).is_none(), "{field}");
    }
}
