// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PLG11: what a resume writes lives in the work the caller's `spawn` runs (ADR 0029, section
//! 4), so that no client can leave between a recorded answer and the claim; and the edges of the
//! router's approvals that no reference test states.

mod support;

use lugos_ag_ui::{AguiRouterOptions, AguiStart, AguiStartContext, Serve, agui_router};
use lugos_core::AbortSignal;
use lugos_hitl::{MemoryApprovalStore, memory_approval_store};
use lugos_testing::fake_model;
use serde_json::{Value, json};
use std::sync::Arc;
use support::router::{
    DAY, DeskDouble, FUTURE, Harness, Log, MovableClock, Setup, agent_over, approval_tool,
    approvals, approve, desk_over, resume_request, run_request, send, text_turn, tool_turn,
};
use support::{Latch, Tasks, done, seen};

struct Slow {
    tasks: Tasks,
    serve: Serve,
    store: Arc<MemoryApprovalStore>,
    desk: Arc<DeskDouble>,
    log: Log,
}

/// A router whose desk, once it wrote an answer, waits for `written`.
fn slow(written: &Latch) -> Slow {
    let (tasks, log, store) = (Tasks::default(), Log::default(), Arc::new(memory_approval_store()));
    let mut desk = DeskDouble::new(desk_over(&store, &MovableClock::new(FUTURE)));
    Arc::get_mut(&mut desk).expect("not shared yet").written = Some(written.signal());
    let start = |_: AguiStartContext| done(AguiStart::new("Publish.", String::new()).into());
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    let script = [tool_turn(&["publish"]), text_turn(&["Published."])].concat();
    let tools = vec![approval_tool("publish", &log)];
    let writer = agent_over(Arc::new(fake_model(script)), "writer", tools, None);
    options.agents.insert("writer".to_owned(), Arc::new(writer));
    options.approvals = Some(approvals(desk.clone()));
    let serve = agui_router(options).expect("a router");
    Slow { tasks, serve, store, desk, log }
}

/// The status of the only record and whether the only run is claimed.
fn stored(store: &MemoryApprovalStore) -> (Value, Value) {
    let stored = json!(store.to_json());
    (stored["records"][0]["status"].clone(), stored["runs"][0]["claimed"].clone())
}

/// FR-PLG11: given a resume whose answer is written while its desk still works, when the client
/// leaves and the server drops the request's future before the claim, then the claim and the run go
/// on without it: the approved tool runs once and the run reaches its end
#[test]
fn a_client_that_leaves_after_its_answer_stops_no_resume() {
    let written = Latch::new();
    let s = slow(&written);
    let run = send(&s.tasks, &s.serve, run_request("author", "r1"));
    let resume = [approve(&run.interrupts()[0])];
    let request = resume_request("writer", Some("editor"), "r2", &resume);
    let leaving = Latch::new();
    let mut response = (s.serve)(request, leaving.signal());
    // The server polls its future until the answer is written, then drops it.
    assert!(futures::FutureExt::now_or_never(&mut response).is_none());
    s.tasks.settle();
    assert!(futures::FutureExt::now_or_never(&mut response).is_none());
    assert_eq!(stored(&s.store), (json!("approved"), json!(false)));
    leaving.abort();
    drop(response);
    assert!(s.log.started().is_empty());

    written.abort();
    s.tasks.settle();

    assert_eq!(seen(&s.desk.calls), ["answer", "resume_options"]);
    assert_eq!(stored(&s.store), (json!("approved"), json!(true)));
    assert_eq!(s.log.ran(), ["publish"]);
    assert_eq!(s.tasks.open(), 0);
}

/// FR-PLG11: given a server that drops a resume's future before polling it, when the spawned work
/// runs, then the resume is served whole
#[test]
fn a_resume_nobody_polls_is_served() {
    let h = Harness::new(Setup::default());
    h.next(tool_turn(&["publish"]));
    let resume = [approve(&h.new_run("r1").interrupts()[0])];
    let model = h.next(text_turn(&["Published."]));
    let request = resume_request("writer", Some("editor"), "r2", &resume);
    drop((h.serve)(request, AbortSignal::default()));
    h.tasks.settle();
    assert_eq!((h.log.ran(), model.requests().len()), (vec!["publish".to_owned()], 1));
    assert_eq!((h.each("status"), h.claimed()), (vec![json!("approved")], vec![true]));
}

/// An approval at the very millisecond its request expires is late: the tool does not run.
#[test]
fn a_request_expires_at_its_own_time() {
    for (late, ran) in [(0, 0), (1, 1)] {
        let h = Harness::new(Setup::default());
        h.next(tool_turn(&["publish"]));
        let resume = [approve(&h.new_run("r1").interrupts()[0])];
        h.clock.set(FUTURE + DAY - late);
        h.next(text_turn(&["Noted."]));
        assert!(h.resume(&resume).succeeded());
        assert_eq!(h.log.ran().len(), ran);
        let status = if ran == 1 { "approved" } else { "pending" };
        assert_eq!(h.each("status"), [status]);
    }
}
