// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/recover-a-question-in-a-durable-run.test.ts
//!
//! Task: keep a server's question across processes with lugos-hitl's desk and a run store, and
//! recover when a process dies while the answered tool call is in flight. A process is killed
//! here by a save that never answers, like a dead process: the run's future is then dropped.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture, Either, FutureExt};
use lugos_core::{
    AbortController, Agent, AgentEvent, AgentOptions, ApprovalAnswer, ApprovalStatus, BoxError,
    Budget, Clock, JournalEntry, ModelStreamPart, RunOptions, RunResult, RunStore, Save, SavePort,
    StopReason, Tool, Written, define_agent,
};
use lugos_hitl::{
    AnswerInput, AnswerOutcome, DeskOptions, DurableRuns, RecordOptions, ResumeReadiness,
    create_approvals, memory_approval_store, memory_run_store,
};
use lugos_mcp::{McpConnection, McpOptions, connect_mcp};
use lugos_testing::{fake_model, sequential_ids};
use serde_json::{Map, Value, json};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{
    McpServer, Retry, call_turn, form, input_required, text_result, text_turn, tool, yes_no,
};

/// The server's opaque state: a short-lived credential, in a real server.
const REQUEST_STATE: &str = "request-state-canary-5f1c";

/// A clock the test moves forward, as time passes between processes.
#[derive(Default)]
struct MovingClock(AtomicU64);

impl Clock for MovingClock {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

/// A save port that dies at its settle save: that save never answers, and `killed` fires.
struct Dying {
    inner: Arc<dyn SavePort>,
    saved: Mutex<Vec<&'static str>>,
    killed: AbortController,
}

impl SavePort for Dying {
    fn journal(&self) -> &[JournalEntry] {
        self.inner.journal()
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        let point = match &save {
            Save::Checkpoint { .. } => "checkpoint",
            Save::Interrupt { .. } => "interrupt",
            Save::Begin { .. } => "begin",
            Save::Settle { .. } => "settle",
            Save::End { .. } => "end",
            _ => "other",
        };
        self.saved.lock().expect("unpoisoned").push(point);
        if point != "settle" {
            return self.inner.save(save);
        }
        self.killed.abort();
        future::pending().boxed()
    }
}

/// Each process defines the agent over the tools its own connection listed.
fn deployer(
    tools: &[Arc<dyn Tool>],
    process: &str,
    script: Vec<Vec<ModelStreamPart>>,
    clock: &Arc<MovingClock>,
) -> Agent {
    let mut options = AgentOptions::default();
    options.name = "deployer".to_owned();
    options.tools = tools.to_vec();
    options.clock = Some(clock.clone());
    options.ids = Some(Arc::new(sequential_ids(&format!("{process}-"))));
    define_agent(Arc::new(fake_model(script)), Budget::new(4), options).expect("an agent")
}

/// FR-MCP10: given a durable run on the hitl desk whose external MCP tool asks once, approved, and a process killed after the retry’s begin, when a second process resumes it, then it ends interrupted with an unknown-outcome request, the server ran the tool twice, and only the run record holds the carry
#[test]
fn fr_mcp10_recover_a_question() {
    let ran = Arc::new(AtomicUsize::new(0));
    let counted = ran.clone();
    let deploy = move |_: &str, _: &Map<String, Value>, retry: &Retry| {
        counted.fetch_add(1, Ordering::SeqCst);
        Some(Ok(match retry.input_responses {
            None => input_required(
                Some(json!({ "confirm": form("Deploy to production?", yes_no()) })),
                Some(REQUEST_STATE),
            ),
            Some(_) => text_result("deployed"),
        }))
    };
    let server = Arc::new(
        McpServer::new("deployer", vec![tool("deploy", Some("Deploys."), json!({}))])
            .answering(deploy),
    );
    let mut connections: Vec<McpConnection> = Vec::new();
    let mut connect = || {
        let connection =
            block_on(connect_mcp(McpOptions::new("http://deployer.test/mcp", server.clone())))
                .expect("connected");
        let tools = connection.tools.clone();
        connections.push(connection);
        tools
    };

    let clock = Arc::new(MovingClock(AtomicU64::new(1_000)));
    let approvals = Arc::new(memory_approval_store());
    let runs = Arc::new(memory_run_store());
    let mut options = DeskOptions::new(approvals.clone(), clock.clone());
    options.runs = Some(DurableRuns {
        store: runs.clone(),
        ids: Arc::new(sequential_ids("lease-")),
        lease_ms: 1_000,
    });
    let desk = create_approvals(options).expect("a desk");
    let done = || text_turn("Deployed.");

    // The first process: the untrusted tool is external; it asks, and the run interrupts.
    let tools = connect();
    let effects: Vec<_> = tools.iter().map(|tool| (tool.spec().name, tool.effect())).collect();
    assert_eq!(effects, [("deploy".to_owned(), lugos_core::Effect::External)]);
    let asking = deployer(&tools, "p1", vec![call_turn(&[("deploy", json!({}))]), done()], &clock);
    let mut first = RunOptions::default();
    first.durable = Some(desk.durable_run().expect("a desk with runs"));
    let events = support::events(asking.run("Deploy.", first).expect("a run"));
    let asked: Vec<AgentEvent> =
        events.into_iter().filter(|event| matches!(event, AgentEvent::Interrupt { .. })).collect();
    assert_eq!(asked.len(), 1);
    let AgentEvent::Interrupt { request, state } = &asked[0] else { unreachable!() };
    let run_id = state.run_id.clone();
    let request_id = request.request_id.clone();
    assert!(serde_json::to_string(&request.carry).expect("JSON").contains(REQUEST_STATE));

    // A person answers on the desk.
    let mut recording = RecordOptions::new(Vec::<String>::new(), 86_400_000);
    recording.asker = Some("alice".to_owned());
    block_on(desk.record(&asked, &recording)).expect("recorded");
    let answer = ApprovalAnswer::Approved { input: None, content: Some(json!({ "ok": true })) };
    let answered =
        block_on(desk.answer(&request_id, AnswerInput { actor: "alice".to_owned(), answer }))
            .expect("answered");
    assert!(matches!(answered, AnswerOutcome::Ok { .. }), "{answered:?}");

    // The resumed process sends the retry, then dies before its settle save.
    let ResumeReadiness::Ready { resume, approvals: answers, durable: Some(durable), .. } =
        block_on(desk.resume_options(&run_id, None)).expect("read")
    else {
        panic!("ready")
    };
    let killed = AbortController::default();
    let dying = Arc::new(Dying { inner: durable, saved: Mutex::default(), killed: killed.clone() });
    let retrying = deployer(&connect(), "p2", vec![done()], &clock);
    let mut second = RunOptions::default();
    second.durable = Some(dying.clone());
    let handle = retrying.resume(&resume, answers, second).expect("a resume");
    let collecting = handle.collect::<Vec<AgentEvent>>();
    let died = block_on(future::select(collecting, killed.signal().fired()));
    assert!(matches!(died, Either::Right(_)), "the process died at its settle save");
    drop(died);
    assert_eq!(*dying.saved.lock().expect("unpoisoned"), ["begin", "settle"]);

    // The carry is kept at rest in the run record's state, the only place that holds it.
    let stranded = block_on(runs.load(&run_id)).expect("loaded").expect("a record");
    assert!(serde_json::to_string(&stranded.state).expect("JSON").contains(REQUEST_STATE));
    let lease = stranded.lease.expect("a lease");

    // Another process acts on resume_options once the dead process's lease has expired.
    clock.0.store(lease.expires_at, Ordering::SeqCst);
    let ResumeReadiness::Ready { resume, approvals: answers, durable, .. } =
        block_on(desk.resume_options(&run_id, None)).expect("read")
    else {
        panic!("ready")
    };
    let mut third = RunOptions::default();
    third.durable = durable;
    let recovering = deployer(&connect(), "p3", vec![done()], &clock);
    let events = support::events(recovering.resume(&resume, answers, third).expect("a resume"));
    let result = RunResult::from_events(&events);
    for connection in &connections {
        connection.close();
    }

    // The outcome of the retry is unknown: the run asks a person, by the tool call's key.
    assert_eq!(result.stop_reason, Some(StopReason::Interrupted));
    let key = format!("{run_id}:1:0");
    let unknown: Vec<Option<String>> = result
        .state
        .expect("a state")
        .approvals
        .iter()
        .map(|request| request.outcome_unknown.as_ref().map(|unknown| unknown.key.clone()))
        .collect();
    assert_eq!(unknown, [Some(key.clone())]);
    assert_eq!(ran.load(Ordering::SeqCst), 2);
    let record = block_on(runs.load(&run_id)).expect("loaded").expect("a record");
    let keys: Vec<&str> = record.journal.iter().map(|entry| entry.key.as_str()).collect();
    assert_eq!(keys, [key.as_str()]);
    let stored = block_on(desk.get(&request_id)).expect("read").expect("a record");
    assert_eq!(stored.status, ApprovalStatus::Approved);
    assert!(!serde_json::to_string(&stored).expect("JSON").contains(REQUEST_STATE));
    assert!(!serde_json::to_string(&approvals.to_json()).expect("JSON").contains(REQUEST_STATE));
}
