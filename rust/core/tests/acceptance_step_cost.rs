// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The core's cost per step does not grow with the run's length (M16, ADR 0020 §8): the run
//! shares its history with each request instead of copying it. The cost is the CPU time of the
//! thread that drives the run (the runtime starts no thread), so that a loaded machine, where the
//! thread waits for a processor, does not fail it; where the system gives no thread CPU time (off
//! Linux), the elapsed time stands in, as FR-FU13 says, so the bounds still hold there on an idle
//! machine. A thread's CPU time still grows when the other hardware threads are busy (its core's
//! SMT sibling and a lower clock: 380 ms became 680 ms for the same 10,000 steps with all 32
//! threads busy, `lugos-fc0`), so the two sizes are measured as a pair, back to back, under the
//! same load, and the test takes the pair of median ratio out of three.
//! The model drops each request it receives, as a provider that has sent it does, so that the
//! history is shared with nothing that outlives the step. Out of this test's scope (ADR 0020 §8):
//! a durable run's checkpoints still copy the history at each save point.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use futures::stream::{self, BoxStream};
use lugos_core::{
    AgentEvent, Budget, ModelPort, ModelRequest, ModelStreamPart, RunOptions, define_agent,
};
use serde_json::json;
use std::sync::Arc;
use std::time::{Duration, Instant};
use support::{returning, settings, tool_turn};

/// The CPU time the calling thread has run, from Linux's `/proc/thread-self/schedstat`; `None`
/// where the system does not give it.
fn thread_cpu_time() -> Option<Duration> {
    let text = std::fs::read_to_string("/proc/thread-self/schedstat").ok()?;
    let nanoseconds = text.split_whitespace().next()?.parse().ok()?;
    Some(Duration::from_nanos(nanoseconds))
}

/// A model that asks for the `noop` tool at every step and drops the request.
struct Looping;

impl ModelPort for Looping {
    fn id(&self) -> &str {
        "test:looping"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        stream::iter(tool_turn(&[("c", "noop", "{}")])).boxed()
    }
}

/// The cost of a run of `steps` steps, each calling the `noop` tool.
fn run_cost(steps: u64) -> Duration {
    let (cpu, wall) = (thread_cpu_time(), Instant::now());
    let mut options = settings::<()>("long");
    options.tools = vec![returning("noop", json!(null)).arc()];
    let agent = define_agent(Arc::new(Looping), Budget::new(steps), options).expect("an agent");
    let mut run = agent.run("go", RunOptions::default()).expect("the run starts");
    let started = block_on(async {
        let mut started = 0;
        while let Some(event) = run.next().await {
            started += u64::from(matches!(event, AgentEvent::StepStarted { .. }));
        }
        started
    });
    assert_eq!(started, steps);
    match (cpu, thread_cpu_time()) {
        (Some(before), Some(after)) => after - before,
        _ => wall.elapsed(),
    }
}

/// A 10,000-step and a 20,000-step run, back to back, so that both see the same load.
fn paired_costs() -> (Duration, Duration) {
    (run_cost(10_000), run_cost(20_000))
}

/// The pair of median ratio, out of three.
fn median_pair() -> (Duration, Duration) {
    let mut pairs = [paired_costs(), paired_costs(), paired_costs()];
    pairs.sort_by(|(a, b), (c, d)| b.div_duration_f64(*a).total_cmp(&d.div_duration_f64(*c)));
    pairs[1]
}

/// FR-FU13: given a model that calls a tool at every step and drops each request, when a
/// 10,000-step run and a 20,000-step run execute, then the first takes under 5 s of thread CPU
/// time and the second under 2.6 times the first
#[test]
fn the_step_cost_does_not_grow_with_the_run() {
    let (ten, twenty) = median_pair();
    assert!(ten < Duration::from_secs(5), "10,000 steps took {ten:?} of CPU time");
    assert!(twenty < ten.mul_f64(2.6), "20,000 steps took {twenty:?}, 10,000 took {ten:?}");
}
