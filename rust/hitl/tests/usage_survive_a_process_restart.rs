// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/survive-a-process-restart.test.ts
//!
//! Task: keep approvals across process restarts. Nothing lives in memory between the pause, the
//! answer and the resume: the desk reads everything from its `ApprovalStore`. `MemoryApprovalStore`
//! serializes to JSON, which stands for your database here; this file restarts after each step, so
//! the answers and the claim must survive too.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, RunOptions, StopReason};
use lugos_hitl::{
    MemoryApprovalStore, MemoryApprovalStoreJson, RecordOptions, ResumeReadiness,
    memory_approval_store,
};
use lugos_testing::{fake_model, fixed_clock};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{Stub, agent, answer, collect, desk, inputs, readiness_json, run_id_of, turn};

/// What one process writes to disk, and what the next one reads back. Processes that share a live
/// store (a database behind the `ApprovalStore` contract) pass that same store to each desk.
fn restart(store: &MemoryApprovalStore) -> Arc<MemoryApprovalStore> {
    let text = serde_json::to_string(&store.to_json()).expect("JSON");
    let saved: MemoryApprovalStoreJson = serde_json::from_str(&text).expect("the saved form");
    Arc::new(MemoryApprovalStore::from_json(saved))
}

/// The same agent definition, as each process builds it at start-up. The scripted model of each
/// process plays only the model calls that process makes.
fn publisher(
    ran: &Arc<Mutex<Vec<serde_json::Value>>>,
    ids: &str,
    before: bool,
) -> lugos_core::Agent {
    let publish = Stub::new("publish").described("Publishes the draft.").recording(ran);
    let reply = if before {
        json!([
            { "type": "tool-call", "callId": "call-1", "name": "publish", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])
    } else {
        json!([
            { "type": "text-delta", "delta": "Published." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])
    };
    agent("publisher", vec![publish.tool()], Arc::new(fake_model(vec![turn(reply)])), 4, ids)
}

/// FR-H3: given a run interrupted in one process, when other processes restored from the JSON
/// store answer it, then resume it, then the run resumes with its original runId, the approved tool
/// runs once, the run ends with end, and the answer and the claim survive each restart
#[test]
fn approvals_survive_each_restart() {
    let ran = Arc::default();
    // Process 1: the run pauses and its request is recorded.
    let events =
        collect(publisher(&ran, "p1-", true).run("Publish the draft.", RunOptions::default()));
    let first = Arc::new(memory_approval_store());
    let recording = RecordOptions::new(["editor"], 86_400_000);
    block_on(desk(first.clone(), Arc::new(fixed_clock(1_000, 0))).record(&events, &recording))
        .expect("recorded");
    let run_id = run_id_of(&events);

    // Process 2: a reviewer answers from the queue.
    let second = restart(&first);
    let reviewer = desk(second.clone(), Arc::new(fixed_clock(2_000, 0)));
    let request = block_on(reviewer.queue("editor")).expect("queued").remove(0);
    assert_eq!(request.run_id, run_id);
    block_on(
        reviewer.answer(&request.request_id, answer("editor", json!({ "answer": "approved" }))),
    )
    .expect("answered");

    // Process 3: the answer is still there; the resume claims the run.
    let third = restart(&second);
    let worker = desk(third.clone(), Arc::new(fixed_clock(3_000, 0)));
    let read = block_on(worker.get(&request.request_id)).expect("read").expect("a record");
    assert_eq!(serde_json::to_value(read.status).expect("JSON"), "approved");
    assert_eq!(read.answered_by.as_deref(), Some("editor"));
    let ready = block_on(worker.resume_options(&request.run_id, None)).expect("read");
    let ResumeReadiness::Ready { resume, approvals, .. } = &ready else {
        panic!("not ready: {}", readiness_json(&ready))
    };
    let handle =
        publisher(&ran, "p3-", false).resume(resume, approvals.clone(), RunOptions::default());
    let resumed: Vec<AgentEvent> = collect(handle);
    // The same run goes on: its events carry the runId of process 1, not a new one.
    assert_eq!(run_id_of(&resumed), run_id);
    let result = lugos_core::RunResult::from_events(&resumed);
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("Published.")));
    assert_eq!(inputs(&ran).len(), 1);

    // Process 4: the claim survived too, so a late double click runs nothing.
    let fourth = desk(restart(&third), Arc::new(fixed_clock(4_000, 0)));
    let late = block_on(fourth.resume_options(&request.run_id, None)).expect("read");
    assert_eq!(readiness_json(&late), json!({ "ready": false, "reason": "claimed" }));
}
