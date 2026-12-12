// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/usage/list-the-approval-queue.test.ts
//!
//! Task: show a reviewer the approval requests waiting for them, with `GET <prefix>/approvals`.
//! This file shows how `assign` routes requests to reviewers with a time to live, what the queue
//! keeps out (other reviewers' requests, expired ones), its order, and its refusals.

mod support;

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_ag_ui::{AguiApprovals, AguiRouterOptions, AguiStart, agui_router};
use lugos_core::{
    ApprovalRecord, ApprovalStore, ApprovalUpdate, ApprovalWrite, BoxError, RunClaim,
    SerializedRunState, StoredRun,
};
use lugos_hitl::{DeskOptions, RecordOptions, create_approvals, memory_approval_store};
use lugos_testing::{fake_model, fixed_clock};
use serde_json::{Value, json};
use std::sync::Arc;
use support::router::{
    DAY, FUTURE, Log, MovableClock, agent_over, approval_tool, approvals, desk_over, raw, send,
    tool_turn,
};
use support::{Tasks, done, requests_of, run_body};

/// Who reviews each tool, and for how long the request stays open: the application's policy.
fn routing(tool: &str) -> RecordOptions {
    match tool {
        "archive" => RecordOptions::new(["archivist"], DAY),
        "breaking" => RecordOptions::new(["editor"], 10), // breaking news: decide now or never
        _ => RecordOptions::new(["editor"], DAY),
    }
}

/// FR-EL6: given two pending requests assigned to editor created at different times, one assigned
/// to other and one expired, when GET /approvals is sent as editor, then with an actor hook
/// returning 401, then editor gets the two pending requests by creation time without the expired
/// one and other’s, and the second request gets 401
#[test]
fn a_reviewer_reads_their_pending_requests() {
    // Four runs in turn: each model call asks for one tool call, which interrupts the run.
    let calls = ["publish", "archive", "breaking", "publish"];
    let script = calls.map(|name| tool_turn(&[name])).concat();
    let log = Log::default();
    let tools = ["publish", "archive", "breaking"].map(|name| approval_tool(name, &log)).to_vec();
    let writer = agent_over(Arc::new(fake_model(script)), "writer", tools, None);
    let (tasks, clock) = (Tasks::default(), MovableClock::new(FUTURE));
    let start = |_| done(AguiStart::new("Handle the next article.", String::new()).into());
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    options.agents.insert("writer".to_owned(), Arc::new(writer));
    let mut hooks = approvals(desk_over(&Arc::new(memory_approval_store()), &clock));
    // Every interrupt of a run gets the routing of its tool.
    hooks.assign = Some(Arc::new(|events, _| {
        let call = requests_of(&events).into_iter().find_map(|request| request.call);
        done(routing(call.map(|call| call.name).as_deref().unwrap_or_default()))
    }));
    options.approvals = Some(hooks);
    // Both routes live under the prefix: the runs and the queue.
    options.prefix = "/ai".to_owned();
    let serve = agui_router(options).expect("a router");
    for at in 0..4 {
        clock.set(FUTURE + at * 1000);
        let run = raw("POST", "/ai/agents/writer/runs", Some("alice"), &run_body("r"));
        assert_eq!(send(&tasks, &serve, run).interrupts().len(), 1);
    }
    clock.set(FUTURE + 5000);

    let listed = send(&tasks, &serve, raw("GET", "/ai/approvals", Some("editor"), &Value::Null));

    assert_eq!(listed.status, 200);
    let queue: Vec<Value> = serde_json::from_str(&listed.text).expect("a queue");
    let expected = |at: u64, record: &Value| {
        json!({
            "requestId": record["requestId"], "runId": record["runId"],
            "callId": "call-publish", "toolName": "publish", "input": { "text": "draft" },
            "effect": "write", "requestReason": "publish needs approval",
            "assignees": ["editor"], "createdAt": at, "expiresAt": at + DAY,
            "status": "pending", "version": 0,
        })
    };
    assert_eq!(queue, [expected(FUTURE, &queue[0]), expected(FUTURE + 3000, &queue[1])]);
    let anonymous = send(&tasks, &serve, raw("GET", "/ai/approvals", None, &Value::Null));
    assert_eq!(anonymous.status, 401);
}

const SECRET: &str = "db password is hunter2";

fn fail<'a, T: Send + 'a>() -> BoxFuture<'a, Result<T, BoxError>> {
    future::ready(Err(SECRET.into())).boxed()
}

/// An approval store whose database is down.
struct Down;

impl ApprovalStore for Down {
    fn save_run<'a>(
        &'a self,
        _: &'a str,
        _: SerializedRunState,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        fail()
    }

    fn load_run<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Option<StoredRun>, BoxError>> {
        fail()
    }

    fn claim_run<'a>(&'a self, _: &'a str, _: u64) -> BoxFuture<'a, Result<RunClaim, BoxError>> {
        fail()
    }

    fn put(&self, _: ApprovalRecord) -> BoxFuture<'_, Result<ApprovalWrite, BoxError>> {
        fail()
    }

    fn get<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        fail()
    }

    fn answer<'a>(
        &'a self,
        _: &'a str,
        _: u64,
        _: ApprovalUpdate,
    ) -> BoxFuture<'a, Result<Option<ApprovalWrite>, BoxError>> {
        fail()
    }

    fn for_run<'a>(&'a self, _: &'a str) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        fail()
    }

    fn pending_for<'a>(
        &'a self,
        _: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        fail()
    }
}

/// given an actor hook or an approval store that throws, when GET /approvals is sent, then 500 with
/// a generic body that never shows the error
#[test]
fn a_failure_never_shows_its_error() {
    let tasks = Tasks::default();
    let queue = |hooks: AguiApprovals| {
        let start = |_| done(AguiStart::new("", ()).into());
        let mut options = AguiRouterOptions::<()>::new(start, tasks.spawn());
        options.approvals = Some(hooks);
        let serve = agui_router(options).expect("a router");
        send(&tasks, &serve, raw("GET", "/approvals", Some("editor"), &Value::Null))
    };
    let mut lost =
        approvals(desk_over(&Arc::new(memory_approval_store()), &MovableClock::new(FUTURE)));
    lost.actor = Some(Arc::new(|_| fail()));
    let down = DeskOptions::new(Arc::new(Down), Arc::new(fixed_clock(0, 0)));
    let down = approvals(Arc::new(create_approvals(down).expect("a desk")));
    for hooks in [lost, down] {
        let answered = queue(hooks);
        assert_eq!(answered.status, 500);
        assert_eq!(answered.text, "The request could not be completed.");
    }
}
