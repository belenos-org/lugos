// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/unit/clock-steps-back.test.ts
//!
//! A clock that steps back gives durations of 0 (`lugos-9tm.2`). The default clock reads the wall
//! clock, which may step back (an NTP correction); the span and metric folds clamp each duration
//! to 0, where an unchecked `u64` subtraction panicked in a debug build (inside `Drop` too, which
//! aborts the process) and recorded about 1.8e16 s in a release build. A run dropped under such a
//! clock is in unit_clock_steps_back_on_drop.rs.

mod support;

use lugos_core::RunOptions;
use lugos_otel::{TraceOptions, traced_agent};
use serde_json::json;
use std::sync::Arc;
use support::stepping::{events, stepping_back};
use support::{RecordingMeter, RecordingTracer, Replayed, collect};

const DURATIONS: [&str; 5] = [
    "gen_ai.client.inference.duration",
    "gen_ai.client.inference.time_to_first_chunk",
    "gen_ai.client.inference.time_per_output_chunk",
    "gen_ai.invoke_agent.duration",
    "gen_ai.execute_tool.duration",
];

/// given a clock that steps back 100 ms at each event, when the span and metric folds fold a run
/// with chunks, a tool call and two model calls, then every duration they compute is 0
#[test]
fn a_clock_that_steps_back_gives_durations_of_0() {
    let (tracer, meter) = (RecordingTracer::default(), RecordingMeter::default());
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(stepping_back()));
    options.meter = Some(Arc::new(meter.clone()));
    let traced = traced_agent(Replayed { name: "reader".to_owned(), events: events() }, options);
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
