// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/score-production-runs-in-the-background.test.ts
//!
//! Task: score a sample of production runs as they end, without slowing the answers down, and
//! send the results to the application's own store. The scorings run when the application drives
//! `flush()`, for example on a background task of its own executor.

mod support;

use futures::executor::block_on;
use futures::future::{FutureExt, ready};
use lugos_core::{AgentOptions, Budget, RunOptions, define_agent};
use lugos_evals::{
    Feedback, OnlineOptions, ScoreResult, ScoredAgent, ScoredRunHandle, ScorerInput, define_scorer,
    scored_agent,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::part;

/// 2026-12-03T00:00:00Z, in milliseconds.
const DECEMBER_3: u64 = 1_796_256_000_000;

/// given a scored agent sampling every other run, when the application serves two questions,
/// then the answers are unchanged and the sampled run reaches the sink as feedback
#[test]
fn a_sampled_run_reaches_the_sink_as_feedback() {
    let reply = |text: &str| {
        vec![
            part(json!({ "type": "text-delta", "delta": text })),
            part(json!({ "type": "finish", "finishReason": { "unified": "stop" } })),
        ]
    };
    let model = fake_model(vec![reply("Refunds are paid within 14 days."), reply("We open at 9.")]);
    let mut options = AgentOptions::default();
    options.name = "help-desk".to_owned();
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("run-")));
    let help_desk = define_agent(Arc::new(model), Budget::new(1), options).expect("an agent");
    // A cheap check a production run can pass without an expected answer.
    let concise = define_scorer("concise", |input| {
        let length = input.result.output.as_ref().and_then(Value::as_str).map_or(0, str::len);
        ready(Ok(ScoreResult::scored(if length <= 80 { 1.0 } else { 0.0 }))).boxed()
    })
    .expect("a named scorer");
    let stored = Arc::new(Mutex::new(Vec::<Feedback>::new()));
    let errors = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = AtomicUsize::new(0);
    let store = Arc::clone(&stored);
    let mut online = OnlineOptions::new(
        vec![concise],
        // The sampling rate is the application's: here, every other run.
        move |_: &ScorerInput| seen.fetch_add(1, Ordering::SeqCst) % 2 == 0,
        // The application's store; a failing store goes to on_error, never to the user.
        move |records: Vec<Feedback>| {
            store.lock().expect("the store").extend(records);
            ready(Ok(())).boxed()
        },
        Arc::new(fixed_clock(DECEMBER_3, 0)),
    );
    let (failures, drops) = (Arc::clone(&errors), Arc::clone(&errors));
    online.on_error =
        Some(Arc::new(move |error| failures.lock().expect("log").push(error.to_string())));
    online.on_drop =
        Some(Arc::new(move |run_id| drops.lock().expect("log").push(format!("dropped {run_id}"))));
    let agent: ScoredAgent = scored_agent(help_desk, online);

    let run: ScoredRunHandle =
        agent.run("When are refunds paid?", RunOptions::default()).expect("a run");
    let first = block_on(run.result());
    let second =
        block_on(agent.run("When do you open?", RunOptions::default()).expect("a run").result());
    // Before shutting down, wait for the scorings still pending.
    block_on(agent.flush());

    assert_eq!(
        [first.output, second.output],
        [Some(json!("Refunds are paid within 14 days.")), Some(json!("We open at 9."))]
    );
    let records: Vec<Value> = stored.lock().expect("the store").iter().map(|r| json!(r)).collect();
    assert_eq!(
        records,
        [json!({ "runId": "run-1", "name": "concise", "at": DECEMBER_3, "value": 1.0 })]
    );
    assert!(errors.lock().expect("log").is_empty());
}
