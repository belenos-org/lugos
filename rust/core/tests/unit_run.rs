// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The run beyond the reference's tests: its result alone, its default ids, its result fold, the
//! abort signal, and the tool calls an abort leaves to `RunHandle::residual`.

mod support;

use futures::FutureExt;
use futures::StreamExt;
use futures::channel::oneshot;
use futures::executor::block_on;
use lugos_core::{
    AbortController, AbortSignal, AgentEvent, AgentOptions, BoxError, Budget, RunOptions,
    RunResult, StopReason, ToolOutput, Usage, define_agent,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use support::{ScriptedModel, SequentialIds, settings, text_turn, tool, tool_turn};

fn usage(input: u64, output: u64) -> Usage {
    Usage { input_tokens: input, output_tokens: output, ..Usage::default() }
}

/// Awaiting the result alone runs the run and folds its events.
#[test]
fn result_alone_runs_the_run() {
    let model = Arc::new(ScriptedModel::new(vec![text_turn(&["a", "b"], 2, 1)]));
    let mut options = AgentOptions::<()>::default();
    options.ids = Some(Arc::new(SequentialIds::default()));
    let agent = define_agent(model, Budget::new(1), options).expect("a valid agent");
    let result = block_on(agent.run("Hi", RunOptions::default()).expect("the run starts").result());
    assert_eq!(
        serde_json::to_value(result).expect("a result has a JSON form"),
        json!({ "output": "ab", "stopReason": "end", "usage": { "inputTokens": 2, "outputTokens": 1 } })
    );
}

/// Without an id generator, a run's ids are distinct version-4 UUIDs.
#[test]
fn default_ids_are_uuids() {
    let model =
        Arc::new(ScriptedModel::new(vec![text_turn(&["a"], 1, 1), text_turn(&["b"], 1, 1)]));
    let agent = define_agent(model, Budget::new(1), AgentOptions::<()>::default()).expect("valid");
    let mut ids = Vec::new();
    for _ in 0..2 {
        for event in block_on(
            agent.run("Hi", RunOptions::default()).expect("the run starts").collect::<Vec<_>>(),
        ) {
            match event {
                AgentEvent::RunStarted { run_id, .. } => ids.push(run_id),
                AgentEvent::TextDelta { message_id, .. } => ids.push(message_id),
                _ => {}
            }
        }
    }
    ids.dedup();
    assert_eq!(ids.len(), 4, "{ids:?}");
    for id in &ids {
        let groups: Vec<&str> = id.split('-').collect();
        assert_eq!(groups.iter().map(|group| group.len()).collect::<Vec<_>>(), [8, 4, 4, 4, 12]);
        assert!(id.chars().all(|c| c == '-' || c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert!(groups[2].starts_with('4'), "version 4: {id}");
        assert!("89ab".contains(&groups[3][..1]), "variant 10: {id}");
    }
    assert_eq!(ids.iter().collect::<std::collections::BTreeSet<_>>().len(), 4);
}

/// The result sums each usage (details kept when either side has them, estimated if either is),
/// and keeps the last output a run.finished carried, JSON null included.
#[test]
fn result_folds_usage_and_output() {
    let detailed = Usage { cached_input_tokens: Some(4), estimated: true, ..usage(10, 2) };
    let with_reasoning = Usage { reasoning_tokens: Some(1), ..usage(1, 1) };
    let result = RunResult::from_events(&[
        AgentEvent::StepStarted { step: 1 },
        AgentEvent::Usage { usage: detailed },
        AgentEvent::Usage { usage: with_reasoning },
        AgentEvent::RunFinished { stop_reason: StopReason::End, output: Some(Value::Null) },
    ]);
    assert_eq!(
        serde_json::to_value(result).expect("a result has a JSON form"),
        json!({
            "output": null,
            "stopReason": "end",
            "usage": {
                "inputTokens": 11, "outputTokens": 3, "cachedInputTokens": 4,
                "reasoningTokens": 1, "estimated": true
            }
        })
    );
    let unfinished = RunResult::from_events(&[AgentEvent::RunFinished {
        stop_reason: StopReason::Interrupted,
        output: None,
    }]);
    assert_eq!(
        serde_json::to_value(unfinished).expect("a result has a JSON form"),
        json!({ "stopReason": "interrupted", "usage": { "inputTokens": 0, "outputTokens": 0 } })
    );
}

/// A default signal never fires; a controller's signal fires once, and `fired` completes at once
/// after it.
#[test]
fn abort_signals() {
    assert!(AbortSignal::default().fired().now_or_never().is_none());
    let controller = AbortController::new();
    let signal = controller.signal();
    let waiting = signal.fired();
    assert!(!signal.is_aborted());
    controller.abort();
    controller.abort();
    assert!(signal.is_aborted());
    assert_eq!(waiting.now_or_never(), Some(()));
    assert_eq!(signal.fired().now_or_never(), Some(()));
}

/// Sets its flag when dropped.
struct Dropped(Arc<AtomicBool>);

impl Drop for Dropped {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

/// Runs a tool that waits for `settle` and aborts the run once it started; returns the handle
/// after its result, the residual future, and the flag the tool's future sets when dropped.
fn aborted_with_a_running_tool(
    settle: oneshot::Receiver<()>,
) -> (impl std::future::Future<Output = ()>, Arc<AtomicBool>, Arc<AtomicBool>, RunResult) {
    let controller = AbortController::new();
    let (started, has_started) = oneshot::channel();
    let started = Mutex::new(Some(started));
    let settle = Mutex::new(Some(settle));
    let dropped = Arc::new(AtomicBool::new(false));
    let settled = Arc::new(AtomicBool::new(false));
    let (guard, done) = (Arc::clone(&dropped), Arc::clone(&settled));
    let slow = tool("slow", move |_, _| {
        if let Some(started) = started.lock().expect("unpoisoned").take() {
            started.send(()).ok();
        }
        let (settle, guard, done) = (
            settle.lock().expect("unpoisoned").take(),
            Dropped(Arc::clone(&guard)),
            Arc::clone(&done),
        );
        async move {
            let _guard = guard;
            if let Some(settle) = settle {
                settle.await.ok();
            }
            done.store(true, Ordering::SeqCst);
            Ok::<_, BoxError>(ToolOutput::Value(json!("late")))
        }
        .boxed()
    });
    let model = Arc::new(ScriptedModel::new(vec![tool_turn(&[("c1", "slow", "{}")])]));
    let mut options = settings::<()>("a");
    options.tools = vec![slow.arc()];
    let agent = define_agent(model, Budget::new(2), options).expect("a valid agent");
    let mut run_options = RunOptions::default();
    run_options.signal = Some(controller.signal());
    let mut run = agent.run("Go", run_options).expect("the run starts");
    let residual = run.residual();
    let result = block_on(async {
        let abort = async {
            has_started.await.ok();
            controller.abort();
        };
        futures::future::join(run.result(), abort).await.0
    });
    (residual, dropped, settled, result)
}

/// After an abort, the run's result resolves while its tool still runs; `residual()` completes
/// once the tool has settled, its result discarded.
#[test]
fn residual_completes_once_the_tools_settle() {
    let (settle, waits) = oneshot::channel();
    let (residual, _, settled, result) = aborted_with_a_running_tool(waits);
    assert_eq!(result.stop_reason, Some(StopReason::Aborted));
    assert!(!settled.load(Ordering::SeqCst));
    let mut residual = Box::pin(residual);
    assert!((&mut residual).now_or_never().is_none());
    settle.send(()).ok();
    assert_eq!(residual.now_or_never(), Some(()));
    assert!(settled.load(Ordering::SeqCst));
}

/// Dropping `residual()` drops the tool calls it holds; a second call has none.
#[test]
fn dropping_residual_drops_the_tools() {
    let (_settle, waits) = oneshot::channel::<()>();
    let (residual, dropped, settled, _) = aborted_with_a_running_tool(waits);
    assert!(!dropped.load(Ordering::SeqCst));
    drop(residual);
    assert!(dropped.load(Ordering::SeqCst));
    assert!(!settled.load(Ordering::SeqCst));
}
