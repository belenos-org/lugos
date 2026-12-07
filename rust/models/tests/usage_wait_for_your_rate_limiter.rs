// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/usage/wait-for-your-rate-limiter.test.ts
//!
//! Task: keep your model calls under a provider's limits, with a limiter of your own. A run that
//! is stopped while its model call waits drops that wait: the limiter's `acquire` future is
//! dropped, and a slot already given is released.

use futures::channel::oneshot;
use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use lugos_core::{
    AbortController, AgentOptions, BoxError, Budget, ModelRequest, ModelStreamPart, ReportedUsage,
    RunOptions, StopReason, define_agent,
};
use lugos_models::{RateLimited, RateLimiter, Release, rate_limited};
use lugos_testing::fake_model;
use serde_json::json;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

fn answer(text: &str) -> Vec<ModelStreamPart> {
    serde_json::from_value(json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 30, "outputTokens": 4 } },
    ]))
    .expect("parts")
}

fn agent(model: RateLimited) -> lugos_core::Agent {
    let mut options: AgentOptions = AgentOptions::default();
    options.name = "support".to_owned();
    define_agent(Arc::new(model), Budget::new(1), options).expect("a valid agent")
}

/// Whether a model call holds the slot, and the model calls waiting for it.
#[derive(Default)]
struct Slot {
    busy: bool,
    waiting: VecDeque<oneshot::Sender<()>>,
}

/// A limiter of one model call at a time, that also counts the tokens reported.
#[derive(Default)]
struct OneAtATime {
    slot: Arc<Mutex<Slot>>,
    used: Mutex<Vec<ReportedUsage>>,
}

impl RateLimiter for OneAtATime {
    fn acquire<'a>(
        &'a self,
        _request: &'a ModelRequest,
    ) -> BoxFuture<'a, Result<Option<Release>, BoxError>> {
        async move {
            loop {
                let turn = {
                    let mut slot = self.slot.lock().expect("unpoisoned");
                    if !slot.busy {
                        slot.busy = true;
                        break;
                    }
                    let (sender, receiver) = oneshot::channel();
                    slot.waiting.push_back(sender);
                    receiver
                };
                turn.await.ok();
            }
            let slot = self.slot.clone();
            let release: Release = Box::new(move || {
                let mut slot = slot.lock().expect("unpoisoned");
                slot.busy = false;
                if let Some(next) = slot.waiting.pop_front() {
                    next.send(()).ok();
                }
            });
            Ok(Some(release))
        }
        .boxed()
    }

    fn record(&self, usage: &ReportedUsage, _request: &ModelRequest) {
        self.used.lock().expect("unpoisoned").push(*usage);
    }
}

/// given rateLimited over a model and a limiter of one model call at a time, when two runs start
/// together, then both answer, one after the other, and the limiter sees each usage
#[test]
fn two_runs_take_turns() {
    let limiter = Arc::new(OneAtATime::default());
    let model = rate_limited(
        Arc::new(fake_model(vec![answer("First."), answer("Second.")])),
        limiter.clone(),
    );
    let agent = agent(model);

    let one = agent.run("One", RunOptions::default()).expect("the run starts").result();
    let two = agent.run("Two", RunOptions::default()).expect("the run starts").result();
    let (one, two) = block_on(future::join(one, two));

    assert_eq!((one.output, two.output), (Some(json!("First.")), Some(json!("Second."))));
    let mut usage = ReportedUsage::default();
    (usage.input_tokens, usage.output_tokens) = (Some(30), Some(4));
    assert_eq!(*limiter.used.lock().expect("unpoisoned"), [usage, usage]);
}

/// A limiter with no free slot: `acquire` never completes, and notes that it was asked.
struct Full(Arc<AtomicBool>);

impl RateLimiter for Full {
    fn acquire<'a>(
        &'a self,
        _request: &'a ModelRequest,
    ) -> BoxFuture<'a, Result<Option<Release>, BoxError>> {
        self.0.store(true, Ordering::SeqCst);
        future::pending().boxed()
    }
}

/// given a limiter with no free slot, when the run is stopped while it waits, then the limiter
/// rejects with the signal reason, the model is never called and the run ends aborted
#[test]
fn a_run_stopped_while_waiting_never_calls_the_model() {
    let provider = Arc::new(fake_model(vec![answer("Never.")]));
    let queued = Arc::new(AtomicBool::new(false));
    let agent = agent(rate_limited(provider.clone(), Arc::new(Full(queued.clone()))));
    let controller = AbortController::new();
    let mut options = RunOptions::default();
    options.signal = Some(controller.signal());

    let mut outcome = agent.run("Hi", options).expect("the run starts").result().boxed();
    while !queued.load(Ordering::SeqCst) {
        assert!((&mut outcome).now_or_never().is_none());
    }
    // Stopping the run drops the waiting acquire: Rust's form of rejecting with the reason.
    controller.abort();
    let result = block_on(outcome);

    assert_eq!(result.stop_reason, Some(StopReason::Aborted));
    assert_eq!(provider.requests(), []);
}
