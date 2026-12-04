// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/bound-a-tool-call-in-time.test.ts
//!
//! Task: bound a tool call in time, so a slow service never blocks the run. lugos has no timer:
//! the caller gives `timeout_signal`, which returns a signal that its own runtime fires after
//! `timeout_ms` (divergence D-7, so the reference's default-timer case is a gap). A tool future
//! runs only while it is polled (divergence D-6): after a run abort, the tool's signal fires once
//! the residual tool calls are polled.

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use futures::future::{BoxFuture, pending, ready};
use lugos_core::{
    AbortController, AbortSignal, AgentEvent, AgentOptions, BoxError, Budget, Effect,
    ModelStreamPart, RunOptions, RunResult, StopReason, Tool, ToolContext, ToolOutput, ToolResult,
    ToolResultKind, define_agent,
};
use lugos_testing::{fake_model, sequential_ids};
use lugos_tools::{TimeoutSignal, ToolDefinition, ToolInputSchema, define_tool};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

struct Member {
    member_id: String,
}

type Execute = Box<
    dyn Fn(ToolContext<Member>) -> BoxFuture<'static, Result<ToolOutput, BoxError>> + Send + Sync,
>;

/// A read tool of `Member`, bounded by `timeout_ms` and `timeout_signal`.
fn timed(
    name: &str,
    timeout_ms: u64,
    timeout_signal: TimeoutSignal,
    execute: Execute,
) -> Arc<dyn Tool<Member>> {
    let input = ToolInputSchema::new(
        json!({ "type": "object" }).as_object().cloned().expect("an object"),
        Ok,
    );
    let mut definition =
        ToolDefinition::new(name, "A lookup.", input, Effect::Read, move |_: Value, ctx| {
            execute(ctx)
        });
    (definition.timeout_ms, definition.timeout_signal) = (Some(timeout_ms), Some(timeout_signal));
    define_tool(definition).expect("a valid tool")
}

/// A timer that never fires.
fn never() -> TimeoutSignal {
    Arc::new(|_| AbortSignal::default())
}

/// Runs `tool` once through an agent: the tool results, the run result, and its residual calls
/// polled once.
fn call_once(
    tool: Arc<dyn Tool<Member>>,
    signal: Option<AbortSignal>,
) -> (Vec<ToolResult>, RunResult) {
    let name = tool.spec().name;
    let script: Vec<Vec<ModelStreamPart>> = serde_json::from_value(json!([
        [
            { "type": "tool-call", "callId": "call-1", "name": name, "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ],
        [
            { "type": "text-delta", "delta": "Done." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ],
    ]))
    .expect("stream parts");
    let mut options = AgentOptions::default();
    options.name = "desk".to_owned();
    options.tools = vec![tool];
    options.ids = Some(Arc::new(sequential_ids("run-")));
    let agent =
        define_agent(Arc::new(fake_model(script)), Budget::new(3), options).expect("an agent");
    let mut run_options = RunOptions::new(Member { member_id: "m-17".to_owned() });
    run_options.signal = signal;
    let mut run = agent.run("Go.", run_options).expect("a run");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    // A tool future runs only while it is polled: poll the calls still running once.
    let _ = run.residual().now_or_never();
    let results = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect();
    (results, RunResult::from_events(&events))
}

/// given tools with timeoutMs that answer in time or throw, when the model calls them, then it
/// receives the value, computed with the whole tool context, and a tool_failed error result, not
/// tool_timeout
#[test]
fn a_tool_that_answers_in_time_is_unchanged() {
    let asked = Arc::new(Mutex::new(Vec::new()));
    let record = Arc::clone(&asked);
    let never_fires: TimeoutSignal = Arc::new(move |ms| {
        record.lock().expect("unpoisoned").push(ms);
        AbortSignal::default()
    });
    let whoami = timed(
        "whoami",
        2_000,
        Arc::clone(&never_fires),
        Box::new(|ctx| {
            let text = format!("{} {}", ctx.context.member_id, ctx.idempotency_key);
            ready(Ok(ToolOutput::Value(json!(text)))).boxed()
        }),
    );
    let broken = timed(
        "broken",
        2_000,
        never_fires,
        Box::new(|_| ready(Err(BoxError::from("the catalogue is down"))).boxed()),
    );

    let (answered, _) = call_once(whoami, None);
    let (failed, _) = call_once(broken, None);

    assert_eq!(*asked.lock().expect("unpoisoned"), [2_000, 2_000]);
    assert_eq!(
        (answered[0].kind, &answered[0].output),
        (ToolResultKind::Value, &json!("m-17 run-1:1:0"))
    );
    assert_eq!(
        (failed[0].kind, &failed[0].output["code"]),
        (ToolResultKind::Error, &json!("tool_failed"))
    );
}

/// FR-TL3: given a tool whose work outlasts timeoutMs and ignores its signal, when the injected
/// timeout fires, then the tool signal is aborted, the model receives tool_timeout at once and the
/// run continues; a run abort still ends the run with aborted
#[test]
fn a_timeout_ends_the_tool_call() {
    let timer = AbortController::new();
    let tool_signal: Arc<Mutex<Option<AbortSignal>>> = Arc::default();
    let (fire, keep) = (timer.clone(), Arc::clone(&tool_signal));
    let slow = timed(
        "slow_lookup",
        50,
        Arc::new(move |_| timer.signal()),
        Box::new(move |ctx| {
            *keep.lock().expect("unpoisoned") = Some(ctx.signal.clone());
            fire.abort(); // the time limit fires while the tool call is running
            pending().boxed() // and the work never settles
        }),
    );

    let (results, result) = call_once(slow, None);

    assert!(tool_signal.lock().expect("unpoisoned").as_ref().is_some_and(AbortSignal::is_aborted));
    assert_eq!(
        (results[0].kind, &results[0].output["code"]),
        (ToolResultKind::Error, &json!("tool_timeout"))
    );
    assert_eq!(result.stop_reason, Some(StopReason::End));

    let caller = AbortController::new();
    let held_signal: Arc<Mutex<Option<AbortSignal>>> = Arc::default();
    let (abort, keep) = (caller.clone(), Arc::clone(&held_signal));
    let held = timed(
        "held",
        50,
        never(),
        Box::new(move |ctx| {
            *keep.lock().expect("unpoisoned") = Some(ctx.signal.clone());
            abort.abort(); // the application aborts the whole run
            pending().boxed()
        }),
    );

    let (_, aborted) = call_once(held, Some(caller.signal()));

    assert!(held_signal.lock().expect("unpoisoned").as_ref().is_some_and(AbortSignal::is_aborted));
    assert_eq!(aborted.stop_reason, Some(StopReason::Aborted));
}

/// given a timeout signal that has already fired, when the tool call starts, then the model
/// receives tool_timeout without waiting for execute
#[test]
fn a_timer_that_already_fired_times_out_at_once() {
    let fired: TimeoutSignal = Arc::new(|_| {
        let controller = AbortController::new();
        controller.abort();
        controller.signal()
    });
    let late = timed("late", 1_000, fired, Box::new(|_| pending().boxed()));

    let (results, _) = call_once(late, None);

    assert_eq!(
        (results[0].kind, &results[0].output["code"]),
        (ToolResultKind::Error, &json!("tool_timeout"))
    );
}

/// given a timed tool tested on its own, when the tool call is aborted by the caller and execute
/// rejects, then execute rejects with the abort reason: an abort is not a timeout
#[test]
fn an_abort_is_not_a_timeout() {
    let lookup = timed(
        "lookup",
        1_000,
        never(),
        Box::new(|ctx| {
            // A lookup that honours its signal.
            let signal = ctx.signal.clone();
            async move {
                signal.fired().await;
                Err(BoxError::from("the user left"))
            }
            .boxed()
        }),
    );
    let caller = AbortController::new();
    caller.abort();
    // A tool can be executed without an agent, with a ToolContext.
    let member = Arc::new(Member { member_id: "m-17".to_owned() });
    let mut ctx = ToolContext::new(member, 1, "call-1".to_owned(), "run-1:1:0".to_owned());
    ctx.signal = caller.signal();

    let error = block_on(lookup.execute(json!({}), ctx)).expect_err("an error");

    assert_eq!(error.to_string(), "the user left");
}
