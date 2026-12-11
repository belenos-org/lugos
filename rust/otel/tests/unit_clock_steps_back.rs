// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A clock that steps back gives durations of 0 (`lugos-9tm.2`). The default clock reads the wall
//! clock, which may step back (an NTP correction); the span and metric folds clamp each duration
//! to 0, where an unchecked `u64` subtraction panicked in a debug build (inside `Drop` too, which
//! aborts the process) and recorded about 1.8e16 s in a release build.

mod support;

use lugos_core::{Clock, RunOptions};
use lugos_otel::{TraceOptions, traced_agent};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use support::{RecordingMeter, RecordingTracer, Replayed, collect, event};

/// A clock that starts at `10_000` ms and steps back 100 ms at each reading.
struct SteppingBack(AtomicU64);

impl Clock for SteppingBack {
    fn now(&self) -> u64 {
        self.0.fetch_sub(100, Ordering::SeqCst)
    }
}

const DURATIONS: [&str; 5] = [
    "gen_ai.client.inference.duration",
    "gen_ai.client.inference.time_to_first_chunk",
    "gen_ai.client.inference.time_per_output_chunk",
    "gen_ai.invoke_agent.duration",
    "gen_ai.execute_tool.duration",
];

fn events() -> Vec<Value> {
    let usage = json!({ "type": "usage", "usage": { "inputTokens": 10, "outputTokens": 5 } });
    vec![
        json!({ "type": "run.started", "runId": "run-1", "agent": "reader", "model": "p:m" }),
        json!({ "type": "step.started", "step": 1 }),
        json!({ "type": "text.delta", "messageId": "m1", "delta": "a" }),
        json!({ "type": "text.delta", "messageId": "m1", "delta": "b" }),
        usage.clone(),
        json!({ "type": "tool.call", "call": { "callId": "c1", "name": "lookup", "input": "{}" } }),
        json!({ "type": "tool.result", "result": {
            "callId": "c1", "name": "lookup", "kind": "value", "output": { "ok": true } } }),
        json!({ "type": "step.started", "step": 2 }),
        usage,
        json!({ "type": "run.finished", "stopReason": "end", "output": "done" }),
    ]
}

/// Given a clock that steps back 100 ms at each event, when a traced run with chunks, a tool call
/// and two model calls ends, then every duration recorded is 0 and the first-chunk time is 0.
#[test]
fn a_clock_that_steps_back_gives_durations_of_0() {
    let (tracer, meter) = (RecordingTracer::default(), RecordingMeter::default());
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(SteppingBack(AtomicU64::new(10_000))));
    options.meter = Some(Arc::new(meter.clone()));
    let events = events().into_iter().map(event).collect();
    let traced = traced_agent(Replayed { name: "reader".to_owned(), events }, options);
    let run = traced.run("Hi", RunOptions::<()>::default()).expect("a run");
    collect(run);
    for name in DURATIONS {
        let values = meter.values(name);
        assert!(!values.is_empty(), "{name} recorded nothing");
        assert!(values.iter().all(|value| *value == 0.0), "{name}: {values:?}");
    }
    let chats = tracer.named("chat ");
    assert_eq!(chats.len(), 2);
    assert_eq!(chats[0].attr("gen_ai.response.time_to_first_chunk"), json!(0.0));
}

/// Given a clock that steps back, when a traced run is dropped before its end, then its open spans
/// end and nothing panics.
#[test]
fn a_run_dropped_under_a_clock_that_steps_back_ends_its_spans() {
    let (tracer, meter) = (RecordingTracer::default(), RecordingMeter::default());
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(SteppingBack(AtomicU64::new(10_000))));
    options.meter = Some(Arc::new(meter.clone()));
    let events = events().into_iter().take(3).map(event).collect();
    let traced = traced_agent(Replayed { name: "reader".to_owned(), events }, options);
    let mut run = traced.run("Hi", RunOptions::<()>::default()).expect("a run");
    let first = futures::executor::block_on(futures::StreamExt::next(&mut run));
    assert!(first.is_some());
    drop(run);
    let (started, ended) = tracer.counts();
    assert_eq!(started, ended);
    assert_eq!(meter.values("gen_ai.invoke_agent.duration"), vec![0.0]);
}
