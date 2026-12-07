// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/usage/audit-who-decided-what.test.ts
//!
//! Task: keep an audit trail of who started, approved and resumed a run, by wrapping the agent
//! and the approval desk, and release a resume that could not be audited.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{AgentEvent, BoxError, ModelStreamPart, RunOptions};
use lugos_governance::{
    AuditEntry, AuditOptions, AuditedAgent, AuditedDesk, AuditedRunHandle, audited_agent,
    audited_desk,
};
use lugos_hitl::{
    DeskOptions, DurableRuns, RecordOptions, ResumeReadiness, create_approvals,
    managed_memory_approval_store, managed_memory_run_store,
};
use lugos_testing::sequential_ids;
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use support::{MovableClock, asked, from_json, interrupts, scripted, write_tool};

/// given an audited agent and an audited durable desk, when a run is interrupted, approved and
/// resumed, then the trail names who did each step, holds no content, and a refused entry stops
/// the resume before it runs
#[test]
fn audit_who_decided_what() {
    let clock = MovableClock::new(1_000);
    let trail = Arc::new(Mutex::new(Vec::<String>::new()));
    // Your sink: here JSON lines. It is awaited; when it fails, the audited operation fails.
    let sink_up = Arc::new(AtomicBool::new(true));
    let (lines, up) = (Arc::clone(&trail), Arc::clone(&sink_up));
    let sink = move |entry: AuditEntry| -> BoxFuture<'static, Result<(), BoxError>> {
        let written = if up.load(Ordering::SeqCst) {
            let line = serde_json::to_string(&entry).map_err(BoxError::from);
            line.map(|line| lines.lock().expect("unpoisoned").push(format!("{line}\n")))
        } else {
            Err(BoxError::from("audit log unavailable"))
        };
        future::ready(written).boxed()
    };
    let audit = AuditOptions::new(sink, clock.clone());
    let mut desk_options =
        DeskOptions::new(Arc::new(managed_memory_approval_store(clock.clone())), clock.clone());
    desk_options.runs = Some(DurableRuns {
        store: Arc::new(managed_memory_run_store(clock.clone())),
        ids: Arc::new(sequential_ids("lease-")),
        lease_ms: 60_000,
    });
    let mut desk_audit = audit.clone();
    desk_audit.tenant = Some("acme".to_owned());
    let desk: AuditedDesk =
        audited_desk(Arc::new(create_approvals(desk_options).expect("a desk")), desk_audit);
    let call_refund: Vec<ModelStreamPart> = from_json(json!([
        { "type": "tool-call", "callId": "c1", "name": "refund", "input": "{\"order\":\"42\"}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]));
    let answer: Vec<ModelStreamPart> = from_json(json!([
        { "type": "text-delta", "delta": "Refunded." },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]));
    // The process that resumes starts a new model: its first model call follows the approval.
    let agent_for =
        |script| scripted(vec![write_tool("refund")], vec![script], clock.clone(), "id-", vec![]);
    // Build the audited agent per request: `actor` is who starts or resumes the run.
    let mut as_user = audit.clone();
    as_user.actor = Some("ada".to_owned());
    as_user.tenant = Some("acme".to_owned());
    let as_user: AuditedAgent = audited_agent(agent_for(call_refund), as_user);

    let mut options = RunOptions::default();
    options.durable = Some(desk.durable_run().expect("durable"));
    let events: Vec<AgentEvent> =
        block_on(as_user.run("Refund order 42.", options).expect("runs").collect());
    let asked_events = interrupts(&events);
    let (request_id, state) = asked(&asked_events[0]);
    let result = block_on(async {
        let mut record = RecordOptions::new(["bob"], 3_600_000);
        record.asker = Some("ada".to_owned());
        desk.record(&asked_events, &record).await.expect("recorded");
        desk.answer(&request_id, from_json(json!({ "actor": "bob", "answer": "approved" })))
            .await
            .expect("answered");

        // A resume whose entries the sink refuses never starts: the claim is released, try again.
        sink_up.store(false, Ordering::SeqCst);
        let refused = desk.resume_options(&state.run_id, None).await.err().expect("refused");
        let failure =
            refused.downcast_ref::<lugos_governance::AuditFailed>().expect("audit_failed");
        assert_eq!(failure.code(), "audit_failed");
        sink_up.store(true, Ordering::SeqCst);
        let ResumeReadiness::Ready { resume, approvals, durable, .. } =
            desk.resume_options(&state.run_id, None).await.expect("read")
        else {
            panic!("not ready")
        };
        clock.set(2_000);
        let mut as_operator = audit.clone();
        as_operator.actor = Some("bob".to_owned());
        let as_operator = audited_agent(agent_for(answer), as_operator);
        let mut options = RunOptions::default();
        options.durable = durable;
        // The handle is a stream of the run's events, each yielded once its entry is accepted.
        let handle: AuditedRunHandle =
            as_operator.resume(&resume, approvals, options).expect("resumes");
        handle.result().await
    });
    assert_eq!(json!(result.stop_reason), json!("end"));

    let trail = trail.lock().expect("unpoisoned").clone();
    let entries: Vec<AuditEntry> =
        trail.iter().map(|line| serde_json::from_str(line).expect("an entry")).collect();
    let steps: Vec<(String, Option<String>, Option<String>)> = entries
        .iter()
        .map(|entry| (entry.kind.clone(), entry.actor.clone(), entry.outcome.clone()))
        .collect();
    let step = |kind: &str, actor: Option<&str>, outcome: Option<&str>| {
        (kind.to_owned(), actor.map(str::to_owned), outcome.map(str::to_owned))
    };
    assert_eq!(
        steps,
        [
            step("run.started", Some("ada"), None),
            step("approval.raised", Some("ada"), None),
            step("run.ended", Some("ada"), Some("interrupted")),
            step("approval.requested", Some("ada"), Some("ok")),
            step("approval.answered", Some("bob"), Some("approved")),
            step("run.claimed", None, None),
            step("run.started", Some("bob"), None),
            step("approval.applied", Some("bob"), Some("approved")),
            step("run.ended", Some("bob"), Some("end")),
        ]
    );
    assert!(entries.iter().all(|entry| entry.run_id.as_deref() == Some(state.run_id.as_str())));
    // No tool input, message or output is in the trail by default; `AuditContent::Entry` adds
    // only the free-text reasons.
    assert!(!trail.concat().contains("42"));
    assert!(!trail.concat().contains("Refunded"));
}
