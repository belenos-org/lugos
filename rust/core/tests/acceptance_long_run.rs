// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/long-run.test.ts
//!
//! A long run (regression lugos-ho1). The reference bounds it with a 30-second timeout: a loop
//! whose cost grows with each step does not finish in it. The test measures the same bound.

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
use support::{returning, settings, tool_turn};

const STEPS: u64 = 10_000;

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
    let began = std::time::Instant::now();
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
    assert!(began.elapsed().as_secs() < 30, "{:?}", began.elapsed());
    assert_eq!(
        terminals,
        [AgentEvent::RunFinished { stop_reason: StopReason::MaxSteps, output: None }]
    );
}
