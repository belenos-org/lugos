// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A run dropped under a clock that steps back (`lugos-9tm.2`): a Rust run handle is dropped, not
//! closed, and the spans its `Drop` ends must not panic on a negative duration.

mod support;

use lugos_core::RunOptions;
use lugos_otel::{TraceOptions, traced_agent};
use std::sync::Arc;
use support::stepping::{events, stepping_back};
use support::{RecordingMeter, RecordingTracer, Replayed};

/// Given a clock that steps back, when a traced run is dropped before its end, then its open spans
/// end and nothing panics.
#[test]
fn a_run_dropped_under_a_clock_that_steps_back_ends_its_spans() {
    let (tracer, meter) = (RecordingTracer::default(), RecordingMeter::default());
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(stepping_back()));
    options.meter = Some(Arc::new(meter.clone()));
    let events = events().into_iter().take(3).collect();
    let traced = traced_agent(Replayed { name: "reader".to_owned(), events }, options);
    let mut run = traced.run("Hi", RunOptions::<()>::default()).expect("a run");
    let first = futures::executor::block_on(futures::StreamExt::next(&mut run));
    assert!(first.is_some());
    drop(run);
    let (started, ended) = tracer.counts();
    assert_eq!(started, ended);
    assert_eq!(meter.values("gen_ai.invoke_agent.duration"), vec![0.0]);
}
