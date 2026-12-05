// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/use-a-traced-agent-like-any-agent.test.ts
//!
//! Task: use the traced agent wherever an agent goes: read its events, await only its result,
//! stop it or cancel it. The traced agent re-yields every event unchanged; this page proves it and
//! shows what happens to the spans when a consumer stops. Stopping means dropping the run: its
//! result is then gone with it (divergence D-5). AG-UI has no Rust implementation in M15.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{AbortController, Agent, AgentEvent, RunOptions, RunResult, StopReason};
use lugos_otel::{TraceOptions, TracedAgent, traced_agent};
use lugos_testing::fixed_clock;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{Recorded, RecordingTracer, Replayed, agent_with, collect, event, returning, turn};

/// A fresh agent that calls a tool, then answers in three text chunks.
fn support() -> Agent {
    let turns = vec![
        turn(json!([
            { "type": "text-delta", "delta": "Looking." },
            { "type": "tool-call", "callId": "c1", "name": "lookup", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "The " },
            { "type": "text-delta", "delta": "answer" },
            { "type": "text-delta", "delta": "." },
            { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 20, "outputTokens": 5 } },
        ])),
    ];
    // A fixed clock and sequential ids make two runs comparable.
    agent_with("support", "fake:model", turns, 4, |options| {
        options.tools = vec![returning("lookup", json!({ "status": "shipped" }))];
    })
}

fn traced(tracer: &RecordingTracer) -> TracedAgent<Agent, (), RecordingTracer> {
    traced_agent(support(), TraceOptions::new(tracer.clone()))
}

fn stop_reason(spans: &[Recorded]) -> Value {
    let run =
        spans.iter().find(|span| span.name == "invoke_agent support").expect("the agent span");
    run.attr("lugos.stop_reason")
}

/// Reads events until one of `kind`, then drops the run, as a consumer that stops reading does.
fn break_at(mut run: impl futures::Stream<Item = AgentEvent> + Unpin, kind: &str) {
    while let Some(event) = block_on(run.next()) {
        if serde_json::to_value(&event).expect("JSON")["type"] == kind {
            break;
        }
    }
}

/// FR-OT5: given a run traced and untraced, a traced run broken out of early, one only awaited and
/// one served over AG-UI, when they run, then traced events and results equal untraced ones, the
/// broken run ends aborted with its spans ended, and the awaited and served runs export all their
/// spans
#[test]
fn a_traced_run_behaves_as_its_agent_s_run() {
    let tracer = RecordingTracer::default();

    // Traced and untraced: the same events and the same result.
    let plain = collect(support().run("Go", RunOptions::default()).expect("starts"));
    let events = collect(traced(&tracer).run("Go", RunOptions::default()).expect("starts"));
    assert_eq!(events, plain);
    assert_eq!(
        block_on(traced(&tracer).run("Go", RunOptions::default()).expect("starts").result()),
        RunResult::from_events(&plain)
    );
    assert_eq!(tracer.spans().len(), 8);
    tracer.reset();

    // Dropping the run while reading its events aborts it, and every span still ends.
    break_at(traced(&tracer).run("Go", RunOptions::default()).expect("starts"), "text.delta");
    let spans = tracer.spans();
    assert_eq!(stop_reason(&spans), "aborted");
    assert_eq!(spans.iter().filter(|span| span.name == "chat model").count(), 1);
    let (started, ended) = tracer.counts();
    assert_eq!(started, ended);
    tracer.reset();

    // A caller that only awaits `result` gets the same spans as one that reads every event.
    let shape = |all: Vec<Recorded>| -> Vec<Value> {
        let root =
            all.iter().find(|span| span.name == "invoke_agent support").map(|span| span.id.clone());
        all.iter()
            .map(|span| {
                json!({
                    "name": span.name, "kind": format!("{:?}", span.kind), "child": span.parent == root,
                    "attributes": span.attributes, "error": span.error, "times": [span.start, span.end],
                })
            })
            .collect()
    };
    let timed = || {
        let mut options = TraceOptions::new(tracer.clone());
        options.clock = Some(Arc::new(fixed_clock(5_000, 10)));
        traced_agent(support(), options)
    };
    let iterated = collect(timed().run("Go", RunOptions::default()).expect("starts"));
    let iterated_spans = shape(tracer.spans());
    tracer.reset();
    let result_only = block_on(timed().run("Go", RunOptions::default()).expect("starts").result());
    assert_eq!(result_only, RunResult::from_events(&iterated));
    assert_eq!(shape(tracer.spans()), iterated_spans);
}

/// given a hand-written agent whose step streams a structured object as object.delta events, when
/// it is traced, then its events and result pass unchanged and the chat span records
/// gen_ai.response.time_to_first_chunk at the first object.delta
#[test]
fn a_hand_written_agent_streaming_an_object_is_traced() {
    let tracer = RecordingTracer::default();
    // Any `Traceable` can be traced, such as one that wraps a service streaming a JSON object.
    let events: Vec<AgentEvent> = [
        json!({ "type": "run.started", "runId": "run-1", "agent": "forecast", "model": "local:small" }),
        json!({ "type": "step.started", "step": 1 }),
        json!({ "type": "object.delta", "messageId": "m1", "partial": { "city": "Lyon" } }),
        json!({ "type": "object.delta", "messageId": "m1", "partial": { "city": "Lyon", "celsius": 4 } }),
        json!({ "type": "usage", "usage": { "inputTokens": 12, "outputTokens": 6 } }),
        json!({ "type": "run.finished", "stopReason": "end", "output": { "city": "Lyon", "celsius": 4 } }),
    ]
    .into_iter()
    .map(event)
    .collect();
    let forecast = Replayed { name: "forecast".to_owned(), events: events.clone() };
    // The clock reads 5000 ms at the step's start, then 10 ms more at each event.
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(fixed_clock(4_990, 10)));
    let traced = traced_agent(forecast, options);

    let seen =
        collect(traced.run("Weather in Lyon?", RunOptions::<()>::default()).expect("starts"));
    let result = block_on(
        traced.run("Weather in Lyon?", RunOptions::<()>::default()).expect("starts").result(),
    );

    assert_eq!(seen, events);
    assert_eq!(result.output, Some(json!({ "city": "Lyon", "celsius": 4 })));
    let chat = tracer.named("chat small");
    assert_eq!(chat[0].attr("gen_ai.response.time_to_first_chunk"), 0.01);
}

/// given a traced run started with the caller's abort signal, when the caller aborts it, or breaks
/// out of its events, then the run ends aborted and its spans end; reading its events twice throws
/// run_consumed, and reading result while iterating leaves every event to the iterator
#[test]
fn the_caller_s_signal_and_a_drop_both_stop_the_run() {
    let tracer = RecordingTracer::default();

    // The caller's signal still cancels the run through the traced agent.
    let controller = AbortController::new();
    let mut options = RunOptions::default();
    options.signal = Some(controller.signal());
    let mut cancelled = traced(&tracer).run("Go", options).expect("starts");
    let mut seen = Vec::new();
    while let Some(event) = block_on(cancelled.next()) {
        if matches!(event, AgentEvent::ToolResult { .. }) {
            controller.abort();
        }
        seen.push(event);
    }
    assert_eq!(RunResult::from_events(&seen).stop_reason, Some(StopReason::Aborted));
    assert_eq!(stop_reason(&tracer.spans()), "aborted");
    tracer.reset();

    // Dropping the run aborts it even when the caller passed a signal of its own.
    let kept = AbortController::new();
    let mut options = RunOptions::default();
    options.signal = Some(kept.signal());
    break_at(traced(&tracer).run("Go", options).expect("starts"), "text.delta");
    assert_eq!(stop_reason(&tracer.spans()), "aborted");
    assert!(!kept.signal().is_aborted()); // the caller's own signal is left alone
    let (started, ended) = tracer.counts();
    assert_eq!(started, ended);

    // Reading events twice cannot be written: `result` consumes the run (divergence D-5). Reading
    // some events then awaiting `result` gives the whole run's result.
    let plain = collect(support().run("Go", RunOptions::default()).expect("starts"));
    let mut both = traced(&tracer).run("Go", RunOptions::default()).expect("starts");
    let first = block_on(both.next());
    assert_eq!(first.as_ref(), plain.first());
    assert_eq!(block_on(both.result()), RunResult::from_events(&plain));
}
