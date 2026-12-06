// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/long-run.test.ts
//!
//! A long run (regression lugos-ho1). The reference bounds it with a 30-second timeout: a loop
//! whose cost grows with each step does not finish in it. The test keeps the same 30-second bound
//! on the run's cost, measured as the CPU time of the thread that drives the run (the runtime
//! starts no thread), so that a loaded machine, where the thread waits for a processor, does not
//! fail it. Where the system gives no thread CPU time, it measures the elapsed time, as the
//! reference does.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use futures::stream::{self, BoxStream};
use lugos_core::{
    AgentEvent, Budget, ModelPort, ModelRequest, ModelStreamPart, RunOptions, StopReason,
    define_agent,
};
use serde_json::json;
use std::sync::Arc;
use std::time::{Duration, Instant};
use support::{returning, settings, tool_turn};

const STEPS: u64 = 10_000;

/// The CPU time the calling thread has run, from Linux's `/proc/thread-self/schedstat`; `None`
/// where the system does not give it.
fn thread_cpu_time() -> Option<Duration> {
    let text = std::fs::read_to_string("/proc/thread-self/schedstat").ok()?;
    let nanoseconds = text.split_whitespace().next()?.parse().ok()?;
    Some(Duration::from_nanos(nanoseconds))
}

/// A model that asks for the `noop` tool at every step.
struct Looping;

impl ModelPort for Looping {
    fn id(&self) -> &str {
        "test:looping"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        stream::iter(tool_turn(&[("c", "noop", "{}")])).boxed()
    }
}

/// given a model that calls a tool at every step, when the run lasts ${steps} steps, then it ends
/// with max_steps and exactly one terminal event
#[test]
fn a_long_run_ends_with_max_steps() {
    let (cpu, wall) = (thread_cpu_time(), Instant::now());
    let mut options = settings::<()>("long");
    let mut noop = returning("noop", json!(null));
    noop.spec.description = "Does nothing.".to_owned();
    options.tools = vec![noop.arc()];
    let agent =
        define_agent(Arc::new(Looping), Budget::new(STEPS), options).expect("a valid agent");

    let mut started = 0;
    let mut terminals = Vec::new();
    let mut run = agent.run("go", RunOptions::default()).expect("the run starts");
    block_on(async {
        while let Some(event) = run.next().await {
            match event {
                AgentEvent::StepStarted { .. } => started += 1,
                AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. } => {
                    terminals.push(event);
                }
                _ => {}
            }
        }
    });

    assert_eq!(started, STEPS);
    let cost = match (cpu, thread_cpu_time()) {
        (Some(before), Some(after)) => after - before,
        _ => wall.elapsed(),
    };
    assert!(cost < Duration::from_secs(30), "{cost:?} of CPU time, {:?} elapsed", wall.elapsed());
    assert_eq!(
        terminals,
        [AgentEvent::RunFinished { stop_reason: StopReason::MaxSteps, output: None }]
    );
}
