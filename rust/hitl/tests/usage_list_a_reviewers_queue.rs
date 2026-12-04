// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/list-a-reviewers-queue.test.ts
//!
//! Task: show each reviewer the requests waiting for them, oldest first. Who the assignees are is
//! the application's rule; the desk records them and answers `queue` and `get`.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, ApprovalWrite, RunOptions};
use lugos_hitl::{RecordOptions, memory_approval_store};
use lugos_testing::fake_model;
use serde_json::json;
use std::sync::Arc;
use support::{MovableClock, Stub, agent, answer, collect, desk, turn};

const DAY: u64 = 86_400_000;

/// The events of a run of a fresh agent, interrupted before its `deploy` tool call.
fn interrupted_deploy(prefix: &str) -> Vec<AgentEvent> {
    let mut deploy = Stub::new("deploy").described("Deploys the service.");
    deploy.schema = json!({ "type": "object", "properties": { "env": { "type": "string" } } });
    let model = fake_model(vec![turn(json!([
        { "type": "tool-call", "callId": "call-1", "name": "deploy", "input": "{\"env\":\"prod\"}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))]);
    collect(
        agent("deployer", vec![deploy.tool()], Arc::new(model), 2, prefix)
            .run("Deploy to prod.", RunOptions::default()),
    )
}

fn request_id(writes: &[ApprovalWrite]) -> String {
    match &writes[0] {
        ApprovalWrite::Ok(record) | ApprovalWrite::Conflict(record) => record.request_id.clone(),
    }
}

/// FR-H6: given requests for two assignees created at different times, one already answered, when
/// queue is called for an assignee, then it lists that assignee's pending requests by creation time
#[test]
fn the_queue_lists_pending_requests_by_creation_time() {
    let clock = MovableClock::new(0);
    let desk = desk(Arc::new(memory_approval_store()), clock.clone());
    let created = |prefix: &str, at: u64, assignees: &[&str]| {
        clock.set(at);
        let options = RecordOptions::new(assignees.iter().copied(), DAY);
        request_id(&block_on(desk.record(&interrupted_deploy(prefix), &options)).expect("ok"))
    };
    let late = created("late-", 300, &["ana"]);
    let bobs = created("bob-", 100, &["bob"]);
    let shared = created("shared-", 200, &["ana", "bob"]);
    let answered = created("answered-", 50, &["ana"]);
    block_on(desk.answer(&answered, answer("ana", json!({ "answer": "denied" })))).expect("ok");

    clock.set(400);
    let queue_of = |assignee: &str| -> Vec<String> {
        let queue = block_on(desk.queue(assignee)).expect("queued");
        queue.into_iter().map(|record| record.request_id).collect()
    };
    assert_eq!(queue_of("ana"), [shared.clone(), late]);
    assert_eq!(queue_of("bob"), [bobs, shared]);
    assert!(queue_of("carol").is_empty());
}

/// given a pending request, when its expiresAt is reached, then it leaves the queue and get reads
/// it as expired; get reads an unknown request as undefined
#[test]
fn an_expired_request_leaves_the_queue() {
    let clock = MovableClock::new(1_000);
    let desk = desk(Arc::new(memory_approval_store()), clock.clone());
    let writes =
        block_on(desk.record(&interrupted_deploy("q-"), &RecordOptions::new(["ana"], 1_000)));
    let request_id = request_id(&writes.expect("ok"));
    let queue = block_on(desk.queue("ana")).expect("queued");
    assert_eq!(queue.len(), 1);
    assert_eq!(queue[0].request_id, request_id);
    assert_eq!(queue[0].tool_name.as_deref(), Some("deploy"));
    assert_eq!(queue[0].input, Some(json!({ "env": "prod" })));

    clock.set(2_000);
    assert!(block_on(desk.queue("ana")).expect("queued").is_empty());
    let read = block_on(desk.get(&request_id)).expect("read").expect("a record");
    assert_eq!(serde_json::to_value(read.status).expect("JSON"), "expired");
    assert_eq!(read.expires_at, 2_000);
    assert_eq!(block_on(desk.get("no-such-request")).expect("read"), None);
}
