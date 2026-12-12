// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PLG10: where a run's work lives (ADR 0029, section 4). A future nobody polls does nothing,
//! so a request's whole work goes to the caller's `spawn` at once: a client that leaves aborts a
//! new run, which still ends its clean-up and its record, and never leaves a claimed run behind.

mod support;

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use futures::stream::StreamExt;
use lugos_ag_ui::{AguiHandlerOptions, AguiResume, AguiStart, Serve, agui_handler};
use lugos_core::{
    AbortController, AgentEvent, Approvals, BoxError, Budget, Decision, Effect, JournalEntry,
    Middleware, RunEnd, Save, SavePort, SerializedRunState, Tool, ToolContext, Written,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use support::{
    Latch, Seen, Tasks, TestTool, agent_options, count, events_of, is, parse_frames, point_of,
    posted, push, read_text, read_until, reply, resume_body, run_body, scripted_with, seen,
    yield_now,
};

/// A stored run: who holds its claim, the points it saved and how it ended. Its end gives the
/// claim up, as a run store does.
#[derive(Default)]
struct Record {
    held: AtomicBool,
    points: Mutex<Vec<&'static str>>,
    ends: Mutex<Vec<Value>>,
}

impl Record {
    fn held(&self) -> bool {
        self.held.load(Ordering::SeqCst)
    }

    fn points(&self) -> Vec<&'static str> {
        self.points.lock().expect("unpoisoned").clone()
    }

    /// The stop reason or the error code of each end.
    fn ends(&self) -> Vec<Value> {
        self.ends.lock().expect("unpoisoned").clone()
    }
}

impl SavePort for Record {
    fn journal(&self) -> &[JournalEntry] {
        &[]
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        async move {
            yield_now().await;
            self.points.lock().expect("unpoisoned").push(point_of(&save));
            if let Save::End { end, .. } = save {
                let end = match end {
                    RunEnd::Stopped { stop_reason, .. } => json!(stop_reason),
                    RunEnd::Failed { error } => json!(error.code),
                };
                self.ends.lock().expect("unpoisoned").push(end);
                self.held.store(false, Ordering::SeqCst);
            }
            Ok(Written::Ok)
        }
        .boxed()
    }
}

/// How a client leaves.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Leaves {
    /// The server drops the response's body.
    Body,
    /// The server fires the request's signal.
    Signal,
    /// The server drops the handler's future while the hook holds the stored run.
    Future,
    /// The client keeps the connection and reads nothing.
    Never,
}

/// What a tool and the test share: the tool began, and may end.
#[derive(Clone, Default)]
struct Held {
    began: Latch,
    gate: Latch,
    /// `began`, then `ended`, or `cleaned up` when the run was aborted meanwhile.
    log: Seen<&'static str>,
}

impl Held {
    /// A write tool that runs until its gate opens, or until its run is aborted, then for a while.
    fn tool(&self, name: &str) -> TestTool {
        let held = self.clone();
        TestTool::new(name, Effect::Write, move |ctx: ToolContext| {
            let held = held.clone();
            async move {
                push(&held.log, "began");
                held.began.abort();
                future::select(ctx.signal.fired().boxed(), held.gate.signal().fired().boxed())
                    .await;
                let last = if ctx.signal.is_aborted() { "cleaned up" } else { "ended" };
                yield_now().await;
                push(&held.log, last);
                Ok(json!({ "published": true }).into())
            }
            .boxed()
        })
    }
}

/// The state of a run interrupted for an approval of each tool in `names`, and all of them
/// approved.
fn interrupted(names: &[&str]) -> (SerializedRunState, Approvals) {
    let calls: Vec<String> = names.iter().map(|name| format!("call-{name}")).collect();
    let calls: Vec<_> = calls.iter().zip(names).map(|(id, name)| (&**id, *name, "{}")).collect();
    let tools = names.iter().map(|name| Arc::new(Held::default().tool(name)) as Arc<dyn Tool>);
    let options = agent_options(tools.collect());
    let (agent, _) = scripted_with(vec![reply(&[], &calls)], Budget::new(5), options);
    let state = events_of(&agent).into_iter().find_map(|event| match event {
        AgentEvent::Interrupt { state, .. } => Some(*state),
        _ => None,
    });
    let state = state.expect("an interrupt");
    let approved = || serde_json::from_value(json!({ "answer": "approved" })).expect("an answer");
    let approvals = state.approvals.iter().map(|each| (each.request_id.clone(), approved()));
    let approvals = approvals.collect();
    (state, approvals)
}

/// A handler that resumes `names`, all approved, under `record`: its hook claims the record, then
/// waits for `claimed` to be let go.
fn resuming(
    tasks: &Tasks,
    record: &Arc<Record>,
    claimed: &Latch,
    names: &[&str],
    tools: Vec<Arc<dyn Tool>>,
    middleware: Vec<Middleware>,
) -> Serve {
    let mut options = agent_options(tools);
    options.middleware = middleware;
    let (agent, _) = scripted_with(vec![reply(&["Published."], &[])], Budget::new(5), options);
    let mut options = AguiHandlerOptions::new(agent, support::start, tasks.spawn());
    let (stored, record, claimed) = (interrupted(names), record.clone(), claimed.clone());
    options.resume = Some(Arc::new(move |_| {
        let ((state, approvals), record, claimed) =
            (stored.clone(), record.clone(), claimed.clone());
        async move {
            assert!(!record.held.swap(true, Ordering::SeqCst), "the run was claimed twice");
            claimed.signal().fired().await;
            let mut resumed = AguiResume::new(state, approvals, ());
            resumed.durable = Some(record.clone());
            resumed.release = Some(Box::new(move || {
                record.held.store(false, Ordering::SeqCst);
                future::ready(Ok(())).boxed()
            }));
            Ok(resumed.into())
        }
        .boxed()
    }));
    agui_handler(options)
}

/// FR-PLG10: given a resumed durable run whose approved tool is running, when the body is dropped,
/// the signal fires, the handler's future is dropped just after the claim, or the body is never
/// read, then the run reaches its end, its approved tool ran once to its end, and its claim is
/// given up
#[test]
fn a_resumed_run_reaches_its_end_whatever_the_client_does() {
    for leaves in [Leaves::Never, Leaves::Body, Leaves::Signal, Leaves::Future] {
        let (tasks, record) = (Tasks::default(), Arc::<Record>::default());
        let (held, claimed, client) = (Held::default(), Latch::new(), AbortController::new());
        let tools = vec![Arc::new(held.tool("publish")) as Arc<dyn Tool>];
        let serve = resuming(&tasks, &record, &claimed, &["publish"], tools, Vec::new());
        let mut answering = Some(serve(posted(&resume_body("r2", &["any"])), client.signal()));
        tasks.settle();
        assert!(record.held(), "{leaves:?}: the hook claimed the run before any answer");
        if leaves == Leaves::Future {
            answering = None;
        }
        claimed.abort();
        tasks.settle();
        assert!(held.began.signal().is_aborted(), "{leaves:?}: the approved tool began");
        let mut response = answering.map(|answering| tasks.block_on(answering));
        match leaves {
            Leaves::Body => drop(response.take()),
            Leaves::Signal => client.abort(),
            Leaves::Future | Leaves::Never => {}
        }
        tasks.settle();
        held.gate.abort();
        tasks.settle();
        assert_eq!(seen(&held.log), ["began", "ended"], "{leaves:?}");
        assert_eq!(record.ends(), [json!("end")], "{leaves:?}");
        assert_eq!((record.held(), tasks.open()), (false, 0), "{leaves:?}");
        if let Some(response) = response {
            let events = parse_frames(&tasks.block_on(read_text(response.body)));
            assert_eq!(events.last().map(|last| &last["type"]), Some(&json!("RUN_FINISHED")));
        }
    }
}

/// FR-PLG10: given a new durable run whose tool is running, when the body is dropped, the signal
/// fires or the handler's future is dropped, then the tool sees the abort and finishes its
/// clean-up, and the run's record ends as aborted; a body never read stops nothing
#[test]
fn a_new_run_is_aborted_when_its_client_leaves() {
    for leaves in [Leaves::Body, Leaves::Signal, Leaves::Future, Leaves::Never] {
        let (tasks, record) = (Tasks::default(), Arc::<Record>::default());
        let (held, client) = (Held::default(), AbortController::new());
        let options = agent_options(vec![Arc::new(held.tool("work").unapproved())]);
        let script = vec![reply(&[], &[("call-work", "work", "{}")]), reply(&["Done."], &[])];
        let (agent, model) = scripted_with(script, Budget::new(5), options);
        let port = record.clone();
        let start = move |_| {
            let mut start = AguiStart::new("Question", ());
            start.durable = Some(port.clone());
            future::ready(Ok(start.into())).boxed()
        };
        let serve = agui_handler(AguiHandlerOptions::new(agent, start, tasks.spawn()));
        let mut answering = Some(serve(posted(&run_body("r1")), client.signal()));
        tasks.settle();
        assert!(held.began.signal().is_aborted(), "{leaves:?}: the tool began");
        let mut response = None;
        match leaves {
            Leaves::Future => drop(answering.take()),
            _ => response = answering.map(|answering| tasks.block_on(answering)),
        }
        match leaves {
            Leaves::Body => drop(response.take()),
            Leaves::Signal => client.abort(),
            Leaves::Future => {}
            Leaves::Never => held.gate.abort(),
        }
        tasks.settle();
        let (last, end, sent) = match leaves {
            Leaves::Never => ("ended", "end", 2),
            _ => ("cleaned up", "aborted", 1),
        };
        assert_eq!(seen(&held.log), ["began", last], "{leaves:?}");
        assert_eq!(record.ends(), [json!(end)], "{leaves:?}");
        assert_eq!((model.requests().len(), tasks.open()), (sent, 0), "{leaves:?}");
    }
}

/// FR-PLG10: given a resumed batch of two approved tool calls, one whose result ends the run (its
/// after_tool hook fails) while the other still runs, when the client reads the stream, then the stream ends at once, the other
/// tool call runs once to its end, and no claim stays held
#[test]
fn a_tool_call_left_behind_by_the_end_of_its_run_is_driven_to_its_end() {
    let (tasks, record) = (Tasks::default(), Arc::<Record>::default());
    let (check, publish, claimed) = (Held::default(), Held::default(), Latch::new());
    let mut stop = Middleware::default();
    stop.after_tool = Some(Arc::new(|_, call, _| {
        let failed = call.name == "check";
        let decided = if failed { Err("no policy".into()) } else { Ok(Decision::Proceed) };
        future::ready(decided).boxed()
    }));
    let tools = vec![
        Arc::new(check.tool("check")) as Arc<dyn Tool>,
        Arc::new(publish.tool("publish")) as Arc<dyn Tool>,
    ];
    let names = ["check", "publish"];
    let serve = resuming(&tasks, &record, &claimed, &names, tools, vec![stop]);
    claimed.abort();
    check.gate.abort();
    let body = resume_body("r2", &["any"]);
    let response = tasks.block_on(serve(posted(&body), Default::default()));
    let events = parse_frames(&tasks.block_on(read_text(response.body)));
    let last = events.last().expect("a terminal event");
    assert!(last["type"] == "RUN_FINISHED" || last["type"] == "RUN_ERROR", "{last}");
    assert_eq!(seen(&publish.log), ["began"], "the stream did not wait for publish");
    assert_eq!(tasks.open(), 1, "publish is still driven");
    publish.gate.abort();
    tasks.settle();
    assert_eq!(seen(&publish.log), ["began", "ended"]);
    assert_eq!((record.ends().len(), record.held(), tasks.open()), (1, false, 0));
}

/// FR-PLG10: given a served run whose spawned work is not polled, when the handler's future and
/// then the response's body are polled, then nothing runs: no hook, no save and no tool; and once
/// the work is polled, every frame is there for the body to read
#[test]
fn the_response_body_runs_nothing_itself() {
    let (tasks, record) = (Tasks::default(), Arc::<Record>::default());
    let (held, claimed) = (Held::default(), Latch::new());
    let tools = vec![Arc::new(held.tool("publish")) as Arc<dyn Tool>];
    let serve = resuming(&tasks, &record, &claimed, &["publish"], tools, Vec::new());
    claimed.abort();
    let mut answering = serve(posted(&resume_body("r2", &["any"])), Default::default());
    assert!((&mut answering).now_or_never().is_none());
    assert!(!record.held(), "polling the handler's future ran the hook");

    let mut body = tasks.block_on(answering).body;
    tasks.settle();
    let started = tasks.block_on(read_until(&mut body, is("RUN_STARTED")));
    assert_eq!(count(&started, "RUN_STARTED"), 1);
    held.gate.abort();
    let points = record.points();
    for _ in 0..3 {
        assert!(body.next().now_or_never().is_none());
    }
    assert_eq!((seen(&held.log), record.points()), (vec!["began"], points));

    tasks.settle();
    assert_eq!(tasks.open(), 0);
    let rest = futures::executor::block_on(read_until(&mut body, is("RUN_FINISHED")));
    assert_eq!(count(&rest, "RUN_FINISHED"), 1);
    assert_eq!(seen(&held.log), ["began", "ended"]);
}
