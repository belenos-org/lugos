// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A client that leaves (ADR 0029, sections 4 and 5): axum drops the answer, or its body, and lugos
//! hears of it.

mod support;

use lugos_axum::lugos_router;
use lugos_core::{AbortController, Effect};
use lugos_hitl::memory_approval_store;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use support::{
    APPROVED, Log, Queue, Tasks, TestTool, agent, approvals, body_of, call, calls, options, post,
    read_until, resume_body, run_body, says, seen, send,
};

const RUNS: &str = "/agents/writer/runs";

/// FR-PLG12: given a new run whose tool waits, when axum drops the body of its answer, or the
/// answer before it was sent, then the run is aborted: its tool sees the abort and ends, and no
/// work is left
#[test]
fn a_new_run_is_aborted() {
    for answered in [true, false] {
        let (tasks, log, never) = (Tasks::default(), Log::default(), AbortController::new());
        let mut options = options(&tasks, &Queue::default());
        let (name, effect) = ("look", Effect::Read);
        let look = TestTool { name, effect, log: log.clone(), wait: Some(never.signal()) };
        let writer = agent("writer", vec![calls("look", "{}")], vec![Arc::new(look)]);
        options.agents.insert("writer".to_owned(), Arc::new(writer));
        let app = lugos_router(options).expect("a router");
        let mut answer = call(&app, post(RUNS, "alice", &run_body("r1")));
        if answered {
            let mut body = body_of(tasks.block_on(answer));
            read_until(&tasks, &mut body, "TOOL_CALL_END");
            tasks.settle();
            assert_eq!((seen(&log.started).len(), seen(&log.ended).len()), (1, 0));
            drop(body);
            tasks.settle();
            assert_eq!(seen(&log.ended), ["look aborted"]);
        } else {
            assert!(futures::FutureExt::now_or_never(&mut answer).is_none());
            drop(answer);
            tasks.settle();
            assert!(seen(&log.started).len() == seen(&log.ended).len());
        }
        assert_eq!(tasks.open(), 0);
    }
}

/// FR-PLG12: given a resumed run whose approved tool waits, when axum drops the body of its answer,
/// then the run goes on in what `spawn` runs: the tool ends once, not aborted, and the run ends
#[test]
fn a_resumed_run_goes_on() {
    let (tasks, log, wait) = (Tasks::default(), Log::default(), AbortController::new());
    let mut options = options(&tasks, &Queue::default());
    let (name, effect) = ("publish", Effect::Write);
    let publish = TestTool { name, effect, log: log.clone(), wait: Some(wait.signal()) };
    let script = vec![calls("publish", "{}"), says("Published.")];
    let writer = agent("writer", script, vec![Arc::new(publish)]);
    options.agents.insert("writer".to_owned(), Arc::new(writer));
    let consents = Arc::new(AtomicBool::new(true));
    options.approvals = Some(approvals(&Arc::new(memory_approval_store()), &consents));
    let app = lugos_router(options).expect("a router");
    let asked = send(&tasks, &app, post(RUNS, "alice", &run_body("r1"))).interrupt();
    let resume = resume_body("r2", &asked, APPROVED);

    let response = tasks.block_on(call(&app, post(RUNS, "editor", &resume)));
    tasks.settle();
    assert_eq!((seen(&log.started), seen(&log.ended).len()), (vec!["publish".to_owned()], 0));
    drop(response);
    tasks.settle();
    assert_eq!((seen(&log.ended).len(), tasks.open()), (0, 1));
    wait.abort();
    tasks.settle();

    assert_eq!((seen(&log.ended), tasks.open()), (vec!["publish".to_owned()], 0));
    assert_eq!(send(&tasks, &app, post(RUNS, "editor", &resume)).status, 409);
}

/// FR-PLG12: given a `spawn` that only keeps its work, when a run is sent, then the answer waits
/// for the spawned work: axum runs none of it
#[test]
fn the_work_runs_in_spawn() {
    let (tasks, log) = (Tasks::default(), Log::default());
    let mut options = options(&tasks, &Queue::default());
    let writer = agent("writer", vec![says("Hello.")], Vec::new());
    options.agents.insert("writer".to_owned(), Arc::new(writer));
    let app = lugos_router(options).expect("a router");
    let mut answer = call(&app, post(RUNS, "alice", &run_body("r1")));
    assert!(futures::FutureExt::now_or_never(&mut answer).is_none());
    assert_eq!((tasks.open(), seen(&log.started).len()), (1, 0));
    assert_eq!(tasks.block_on(answer).status(), 200);
}
