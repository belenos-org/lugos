// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/let-unanswered-requests-expire.test.ts
//!
//! Task: give every approval request a time to live, so that a request nobody answers resumes as
//! denied instead of blocking the run forever. There is no timer: the desk reads the clock it was
//! given.

mod support;

use futures::executor::block_on;
use lugos_core::{ApprovalWrite, RunOptions, ToolResultKind};
use lugos_hitl::{MemoryApprovalStoreJson, RecordOptions, ResumeReadiness, memory_approval_store};
use lugos_testing::fake_model;
use serde_json::json;
use std::sync::Arc;
use support::{
    MovableClock, Stub, agent, collect, desk, inputs, is_config_error, results, resume, turn,
};

/// FR-H5: given a request whose expiresAt is reached, when it is read and the run resumes, then it
/// reads as expired, resumes as denied with the reason expired, and the tool does not run
#[test]
fn an_expired_request_resumes_as_denied() {
    let ran = Arc::default();
    let send = Stub::new("send_email").described("Sends the report.").recording(&ran);
    let model = fake_model(vec![
        turn(json!([
            { "type": "tool-call", "callId": "call-1", "name": "send_email", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "Not sent: nobody approved it in time." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])),
    ]);
    let mailer = agent("mailer", vec![send.tool()], Arc::new(model), 4, "mail-");
    let clock = MovableClock::new(1_000);
    let desk = desk(Arc::new(memory_approval_store()), clock.clone());
    let events = collect(mailer.run("Send the report.", RunOptions::default()));
    let writes = block_on(desk.record(&events, &RecordOptions::new(["ana"], 1_000))).expect("ok");
    let ApprovalWrite::Ok(record) = &writes[0] else { panic!("written") };

    clock.set(1_999);
    let read = block_on(desk.get(&record.request_id)).expect("read").expect("a record");
    assert_eq!(serde_json::to_value(read.status).expect("JSON"), "pending");
    clock.set(2_000); // createdAt + ttlMs: expired from this instant on
    let read = block_on(desk.get(&record.request_id)).expect("read").expect("a record");
    assert_eq!(serde_json::to_value(&read).expect("JSON")["status"], "expired");
    assert_eq!(read.expires_at, 2_000);

    let ready = block_on(desk.resume_options(&record.run_id, None)).expect("read");
    let ResumeReadiness::Ready { approvals, .. } = &ready else { panic!("ready") };
    assert_eq!(
        serde_json::to_value(&approvals[&record.request_id]).expect("JSON"),
        json!({ "answer": "denied", "reason": "expired" })
    );
    let outputs: Vec<_> =
        results(&resume(&mailer, &ready)).into_iter().map(|r| (r.kind, r.output)).collect();
    assert_eq!(
        outputs,
        [(ToolResultKind::Denied, json!({ "code": "denied", "message": "expired" }))]
    );
    assert!(inputs(&ran).is_empty());
}

/// given a time to live that is not a positive number, when a run is recorded, then record throws
/// LugosConfigError and stores nothing
#[test]
fn a_time_to_live_of_zero_is_refused() {
    let store = Arc::new(memory_approval_store());
    let desk = desk(store.clone(), MovableClock::new(0));
    // A time to live is a `u64`: 0 is the only one that is not positive.
    let error = block_on(desk.record(&[], &RecordOptions::new(["ana"], 0))).expect_err("refused");
    assert!(is_config_error(&error), "{error}");
    assert_eq!(store.to_json(), MemoryApprovalStoreJson::default());
}
