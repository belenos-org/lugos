// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/report-a-run-as-a-task.test.ts
//!
//! Task: answer "where is my run?" from a status endpoint, in the words of MCP tasks or A2A. A
//! durable run's record says it all: `run_status` reads it at a time, and `mcp_task_status` and
//! `a2a_task_state` map the result.

mod support;

use futures::executor::{LocalPool, block_on};
use futures::task::LocalSpawnExt;
use futures::{FutureExt, StreamExt, future};
use lugos_core::{
    AgentEvent, BoxError, Effect, RunEnd, RunOptions, RunRecord, RunStore, Tool, ToolContext,
    ToolOutput, ToolSpec,
};
use lugos_hitl::{
    A2aTaskState, DeskOptions, DurableRuns, FinishedStopReason, McpTaskStatus, RunStatus,
    a2a_task_state, create_approvals, mcp_task_status, memory_approval_store, memory_run_store,
    run_status,
};
use lugos_testing::sequential_ids;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{MovableClock, Stub, agent, collect, from_json, run_id_of, turn};

const LEASE_MS: u64 = 10_000;

/// What a status endpoint returns for one run.
fn task_view(record: &RunRecord, now: u64) -> Value {
    let status = run_status(record, now);
    json!({ "status": status, "mcp": mcp_task_status(&status), "a2a": a2a_task_state(&status) })
}

fn durable(port: Arc<dyn lugos_core::SavePort>) -> RunOptions {
    let mut options = RunOptions::default();
    options.durable = Some(port);
    options
}

/// A read tool that never returns: the process dies in it.
struct Render;

impl Tool for Render {
    fn spec(&self) -> ToolSpec {
        from_json(
            json!({ "name": "render", "description": "Renders the draft.", "inputSchema": { "type": "object" } }),
        )
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> futures::future::BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::pending().boxed()
    }
}

/// given durable runs that paused for approval, ended with an output, failed, and died holding a
/// lease, when a status endpoint reads their records, then they read input_required, completed
/// with the output, failed with the error of the run, and working until the lease expires
#[test]
fn a_status_endpoint_reads_each_run() {
    let clock = MovableClock::new(1_000);
    let run_store = Arc::new(memory_run_store());
    let mut options = DeskOptions::new(Arc::new(memory_approval_store()), clock.clone());
    let ids = Arc::new(sequential_ids("lease-"));
    options.runs = Some(DurableRuns { store: run_store.clone(), ids, lease_ms: LEASE_MS });
    let desk = create_approvals(options).expect("a valid desk");
    let port = || desk.durable_run().expect("a desk with runs");
    let read = |run_id: &str| {
        let record = block_on(run_store.load(run_id)).expect("loaded").expect("a record");
        task_view(&record, lugos_core::Clock::now(&*clock))
    };
    let publish = Stub::new("publish").described("Publishes.");
    let model = lugos_testing::fake_model(vec![
        turn(json!([
            { "type": "tool-call", "callId": "call-1", "name": "publish", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "Draft ready." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])),
    ]);
    let writer = agent("writer", vec![publish.tool()], Arc::new(model), 4, "run-");

    let paused = run_id_of(&collect(writer.run("Publish the draft.", durable(port()))));
    let interrupted = json!({ "status": { "kind": "interrupted" }, "mcp": "input_required", "a2a": "TASK_STATE_INPUT_REQUIRED" });
    assert_eq!(read(&paused), interrupted);

    let ended = run_id_of(&collect(writer.run("Write a draft.", durable(port()))));
    assert_eq!(
        read(&ended),
        json!({
            "status": { "kind": "finished", "stopReason": "end", "output": "Draft ready." },
            "mcp": "completed",
            "a2a": "TASK_STATE_COMPLETED",
        })
    );

    // A run whose model fails ends with run.error: the task completed (MCP) or failed (A2A).
    let down =
        turn(json!([{ "type": "error", "error": { "message": "The upstream service is down." } }]));
    let broken =
        agent("writer", vec![], Arc::new(lugos_testing::fake_model(vec![down])), 2, "broken-");
    let failed = collect(broken.run("Write.", durable(port())));
    let Some(AgentEvent::RunError { error }) = failed.last() else { panic!("no run.error") };
    assert_eq!(
        read(&run_id_of(&failed)),
        json!({ "status": { "kind": "failed", "error": error }, "mcp": "completed", "a2a": "TASK_STATE_FAILED" })
    );

    // A run whose process is busy in a tool call holds a lease: working while it is live, then
    // stranded once it expires (its process died or stopped writing).
    let render = turn(json!([
        { "type": "tool-call", "callId": "call-1", "name": "render", "input": "{}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]));
    let slow = agent(
        "writer",
        vec![Arc::new(Render)],
        Arc::new(lugos_testing::fake_model(vec![render])),
        2,
        "slow-",
    );
    let handle = slow.run("Render the draft.", durable(port())).expect("the run starts");
    let mut process = LocalPool::new();
    process.spawner().spawn_local(handle.for_each(|_| future::ready(()))).expect("spawned");
    process.run_until_stalled();
    let working =
        json!({ "status": { "kind": "running" }, "mcp": "working", "a2a": "TASK_STATE_WORKING" });
    assert_eq!(read("slow-1"), working);
    let lease =
        block_on(run_store.load("slow-1")).expect("loaded").and_then(|r| r.lease).expect("a lease");
    clock.set(lease.expires_at - 1);
    assert_eq!(read("slow-1")["status"], json!({ "kind": "running" }));
    clock.set(lease.expires_at); // from this instant any resume_options may take the run over
    let stranded =
        json!({ "status": { "kind": "stranded" }, "mcp": "working", "a2a": "TASK_STATE_WORKING" });
    assert_eq!(read("slow-1"), stranded);
}

/// given each way a run can finish or fail, when it is mapped, then MCP reads completed except
/// cancelled for an abort, and A2A tells success, failure, refusal and cancellation apart
#[test]
fn each_finish_and_failure_maps() {
    let finished = |stop_reason: &str| json!({ "kind": "finished", "stopReason": stop_reason });
    let failed = json!({ "kind": "failed", "error": { "name": "LugosError", "message": "The model failed.", "code": "model_failed" } });
    let table = [
        (finished("end"), "completed", "TASK_STATE_COMPLETED"),
        (finished("max_steps"), "completed", "TASK_STATE_FAILED"),
        (finished("budget"), "completed", "TASK_STATE_FAILED"),
        (finished("denied"), "completed", "TASK_STATE_REJECTED"),
        (finished("aborted"), "cancelled", "TASK_STATE_CANCELED"),
        (failed, "completed", "TASK_STATE_FAILED"),
    ];
    for (status, mcp, a2a) in table {
        let read: RunStatus = from_json(status.clone());
        let (mcp_status, a2a_state): (McpTaskStatus, A2aTaskState) =
            (mcp_task_status(&read), a2a_task_state(&read));
        let mapped = json!([mcp_status, a2a_state]);
        assert_eq!(mapped, json!([mcp, a2a]), "{status}");
    }
    // An interrupted run is not finished; it has a status of its own.
    assert!(serde_json::from_value::<RunStatus>(finished("interrupted")).is_err());
    assert!(serde_json::from_value::<FinishedStopReason>(json!("interrupted")).is_err());
}

/// given records a run store may hold from another writer, when runStatus reads them, then an end
/// without output is finished without output, an end that says interrupted is interrupted, and an
/// ended record without its end is failed
#[test]
fn records_from_another_writer() {
    let run_store = Arc::new(memory_run_store());
    let mut options = DeskOptions::new(Arc::new(memory_approval_store()), MovableClock::new(0));
    let ids = Arc::new(sequential_ids("lease-"));
    options.runs = Some(DurableRuns { store: run_store.clone(), ids, lease_ms: LEASE_MS });
    let desk = create_approvals(options).expect("a valid desk");
    let hi = turn(
        json!([{ "type": "text-delta", "delta": "Hi." }, { "type": "finish", "finishReason": { "unified": "stop" } }]),
    );
    let writer = agent("writer", vec![], Arc::new(lugos_testing::fake_model(vec![hi])), 2, "run-");
    collect(writer.run("Hello.", durable(desk.durable_run().expect("a desk with runs"))));
    let stored = block_on(run_store.load("run-1")).expect("loaded").expect("a record");
    let with_end = |end: Value| RunRecord { end: Some(from_json::<RunEnd>(end)), ..stored.clone() };
    let budget = run_status(&with_end(json!({ "stopReason": "budget" })), 0);
    assert_eq!(
        serde_json::to_value(budget).expect("JSON"),
        json!({ "kind": "finished", "stopReason": "budget" })
    );
    let interrupted = run_status(&with_end(json!({ "stopReason": "interrupted" })), 0);
    assert_eq!(interrupted, RunStatus::Interrupted);
    let without_end = run_status(&RunRecord { end: None, ..stored.clone() }, 0);
    assert_eq!(
        serde_json::to_value(without_end).expect("JSON"),
        json!({ "kind": "failed", "error": { "name": "Error", "message": "The run record ended without its end." } })
    );
}
