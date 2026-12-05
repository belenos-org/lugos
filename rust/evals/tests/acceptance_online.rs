// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/acceptance/online.test.ts
//!
//! Online scoring (ADR 0014, section 9): FR-EVL17 to FR-EVL21, through the crate's public API.
//! Rust has no ambient executor: a scoring runs when the caller drives `flush()`, so it never
//! slows a run down.

mod support;

use futures::executor::block_on;
use futures::future::{FutureExt, pending, ready};
use futures::stream::StreamExt;
use lugos_core::{
    Agent, AgentEvent, AgentOptions, ApprovalAnswer, Approvals, BoxError, Budget, Effect,
    ErrorCode, LugosError, ModelStreamPart, RunOptions, Tool, ToolContext, ToolOutput, ToolSpec,
    define_agent,
};
use lugos_evals::{
    EvalCase, Feedback, FeedbackLink, OnlineOptions, ScoreResult, Scorer, ScorerInput,
    define_scorer, scored_agent,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::part;

fn say(text: &str) -> Vec<ModelStreamPart> {
    vec![
        part(json!({ "type": "text-delta", "delta": text })),
        part(json!({ "type": "finish", "finishReason": { "unified": "stop" },
            "usage": { "inputTokens": 10, "outputTokens": 5 } })),
    ]
}

fn help_desk(script: Vec<Vec<ModelStreamPart>>, tools: Vec<Arc<dyn Tool>>) -> Agent {
    let mut options = AgentOptions::default();
    options.name = "help-desk".to_owned();
    options.tools = tools;
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("run-")));
    define_agent(Arc::new(fake_model(script)), Budget::new(3), options).expect("an agent")
}

/// Options scoring every run with `scorers`, into a sink that keeps nothing.
fn options(scorers: Vec<Scorer>) -> OnlineOptions {
    OnlineOptions::new(
        scorers,
        |_: &ScorerInput| true,
        |_: Vec<Feedback>| ready(Ok(())).boxed(),
        Arc::new(fixed_clock(0, 0)),
    )
}

/// A scorer that never settles.
fn never(name: &str) -> Scorer {
    define_scorer(name, |_| pending().boxed()).expect("a named scorer")
}

/// A scorer that records what it receives and scores 1.
fn recording(seen: &Arc<Mutex<Vec<ScorerInput>>>) -> Scorer {
    let seen = Arc::clone(seen);
    define_scorer("seen", move |input| {
        seen.lock().expect("the log").push(input.clone());
        ready(Ok(ScoreResult::scored(1.0))).boxed()
    })
    .expect("a named scorer")
}

/// FR-EVL17: given scoredAgent and the bare agent with the same ids and script, and a scorer
/// that never settles, when a run is consumed, then the events are deep-equal and the stream ends
/// while the scoring is still pending
#[test]
fn a_scored_run_yields_the_bare_events_and_ends_before_its_scoring() {
    let question = "When are refunds paid?";
    let bare = help_desk(vec![say("Within 14 days.")], vec![]);
    let bare: Vec<AgentEvent> =
        block_on(bare.run(question, RunOptions::default()).expect("a run").collect());
    let pending =
        scored_agent(help_desk(vec![say("Within 14 days.")], vec![]), options(vec![never("slow")]));

    let scored: Vec<AgentEvent> =
        block_on(pending.run(question, RunOptions::default()).expect("a run").collect());
    let flushed = pending.flush().now_or_never().is_some();

    assert_eq!(scored, bare);
    assert!(!flushed);
}

/// FR-EVL18: given a raw scorer that throws synchronously, a rejecting sink, a throwing sample
/// and a throwing onError, when runs are consumed, then no run fails, no unhandled rejection is
/// observed, onError receives each failure but its own, and flush resolves
#[test]
fn a_failing_scorer_or_sink_reaches_on_error_and_never_the_run() {
    let errors = Arc::new(Mutex::new(Vec::<String>::new()));
    let broken = define_scorer("broken", |_| {
        ready(Err(LugosError::new(ErrorCode::RunStoreFailed, "scorer broke"))).boxed()
    })
    .expect("a named scorer");
    let samples = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&samples);
    // A sample and an on_error that fail do not compile in Rust: each returns plain data
    // (divergence D-10). The first run is left out, as the reference's throwing sample leaves it.
    let mut online = OnlineOptions::new(
        vec![broken],
        move |_: &ScorerInput| counted.fetch_add(1, Ordering::SeqCst) > 0,
        |_: Vec<Feedback>| ready(Err::<(), BoxError>("sink broke".into())).boxed(),
        Arc::new(fixed_clock(0, 0)),
    );
    let log = Arc::clone(&errors);
    online.on_error =
        Some(Arc::new(move |error| log.lock().expect("the log").push(error.to_string())));
    let agent = scored_agent(help_desk(vec![say("a"), say("b")], vec![]), online);

    let first = block_on(agent.run("one", RunOptions::default()).expect("a run").result());
    let second = block_on(agent.run("two", RunOptions::default()).expect("a run").result());
    block_on(agent.flush());

    let ends = [first.stop_reason, second.stop_reason].map(|stop| json!(stop));
    assert_eq!(ends, [json!("end"), json!("end")]);
    assert_eq!(samples.load(Ordering::SeqCst), 2);
    assert_eq!(*errors.lock().expect("the log"), ["run_store_failed: scorer broke", "sink broke"]);
}

/// FR-EVL19: given maxPending 2 and 5 runs whose scorers are blocked, when the runs are consumed,
/// then 3 are dropped and onDrop is called 3 times
#[test]
fn runs_beyond_max_pending_are_dropped() {
    let dropped = Arc::new(Mutex::new(Vec::<String>::new()));
    let log = Arc::clone(&dropped);
    let mut online = options(vec![never("blocked")]);
    online.max_pending = 2;
    online.on_drop =
        Some(Arc::new(move |run_id| log.lock().expect("the log").push(run_id.to_owned())));
    let script = ["1", "2", "3", "4", "5"].map(say).to_vec();
    let agent = scored_agent(help_desk(script, vec![]), online);

    for index in 0..5 {
        block_on(
            agent.run(format!("question {index}"), RunOptions::default()).expect("a run").result(),
        );
    }

    assert_eq!(dropped.lock().expect("the log").len(), 3);
}

/// FR-EVL20: given sample returning false, when runs are consumed, then nothing is scored and the
/// sink is never called
#[test]
fn an_unsampled_run_is_not_scored() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sinks = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&sinks);
    let online = OnlineOptions::new(
        vec![recording(&seen)],
        |_: &ScorerInput| false,
        move |_: Vec<Feedback>| {
            counted.fetch_add(1, Ordering::SeqCst);
            ready(Ok(())).boxed()
        },
        Arc::new(fixed_clock(0, 0)),
    );
    let agent = scored_agent(help_desk(vec![say("a"), say("b")], vec![]), online);

    block_on(agent.run("one", RunOptions::default()).expect("a run").result());
    let _: Vec<AgentEvent> =
        block_on(agent.run("two", RunOptions::default()).expect("a run").collect());
    block_on(agent.flush());

    assert!(seen.lock().expect("the log").is_empty());
    assert_eq!(sinks.load(Ordering::SeqCst), 0);
}

/// A tool that needs an approval before it refunds.
struct Refund;

impl Tool for Refund {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "refund".to_owned(),
            description: "Refund an order.".to_owned(),
            input_schema: json!({ "type": "object" }).as_object().cloned().unwrap_or_default(),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Write
    }

    fn needs_approval<'a>(
        &'a self,
        _input: &'a Value,
        _ctx: &'a ToolContext,
    ) -> futures::future::BoxFuture<'a, Result<bool, BoxError>> {
        ready(Ok(true)).boxed()
    }

    fn execute(
        &self,
        _input: Value,
        _ctx: ToolContext,
    ) -> futures::future::BoxFuture<'static, Result<ToolOutput, BoxError>> {
        ready(Ok(ToolOutput::Value(json!({ "refunded": true })))).boxed()
    }
}

/// FR-EVL21: given runs consumed through result, through an early break, ending in run.error, and
/// a run interrupted then resumed, when scoredAgent scores them, then result and run.error runs
/// are scored, the broken one is not, the interrupted one once when its resume ends, and scorers
/// receive case { id: runId }
#[test]
fn ended_runs_are_scored_once_and_broken_or_interrupted_ones_are_not() {
    let seen = Arc::new(Mutex::new(Vec::<ScorerInput>::new()));
    let sunk = Arc::new(Mutex::new(Vec::<Vec<Feedback>>::new()));
    let options = || {
        let sunk = Arc::clone(&sunk);
        let mut online = OnlineOptions::new(
            vec![recording(&seen)],
            |_: &ScorerInput| true,
            move |records: Vec<Feedback>| {
                sunk.lock().expect("the sink").push(records);
                ready(Ok(())).boxed()
            },
            Arc::new(fixed_clock(7, 0)),
        );
        online.link = Some(Arc::new(|run_id: &str| {
            let mut link = FeedbackLink::default();
            link.response_id = Some(format!("resp-{run_id}"));
            link
        }));
        online
    };

    let via_result = scored_agent(help_desk(vec![say("Within 14 days.")], vec![]), options());
    block_on(
        via_result.run("When are refunds paid?", RunOptions::default()).expect("a run").result(),
    );
    let broken = scored_agent(help_desk(vec![say("A long answer.")], vec![]), options());
    let mut run = broken.run("Tell me everything.", RunOptions::default()).expect("a run");
    // Dropping the run before it ends is the early break: the run is dropped, never scored.
    while let Some(event) = block_on(run.next()) {
        if matches!(event, AgentEvent::TextDelta { .. }) {
            break;
        }
    }
    drop(run);
    let upstream = part(json!({ "type": "error",
        "error": { "name": "Error", "message": "upstream down" }, "requestSent": true }));
    let failing = scored_agent(help_desk(vec![vec![upstream]], vec![]), options());
    block_on(failing.run("Hello?", RunOptions::default()).expect("a run").result());
    block_on(futures::future::join3(via_result.flush(), broken.flush(), failing.flush()));

    let observed: Vec<(EvalCase, Value)> = seen
        .lock()
        .expect("the log")
        .iter()
        .map(|input| {
            let end = input.result.stop_reason.map_or_else(
                || json!(input.result.error.as_ref().map(|error| error.name.clone())),
                |stop| json!(stop),
            );
            (input.case.clone(), end)
        })
        .collect();
    assert_eq!(observed.len(), 2);
    assert_eq!(observed[0], (EvalCase::new("run-1"), json!("end")));
    assert_eq!(observed[1].0, EvalCase::new("run-1"));
    assert!(observed[1].1.is_string());
    let last = seen.lock().expect("the log")[1].events.last().cloned();
    assert!(matches!(last, Some(AgentEvent::RunError { .. })));
    let first: Vec<Value> =
        sunk.lock().expect("the sink")[0].iter().map(|record| json!(record)).collect();
    assert_eq!(
        first,
        [
            json!({ "runId": "run-1", "name": "seen", "at": 7, "value": 1.0, "responseId": "resp-run-1" })
        ]
    );

    // Iterating the stream and then reading `result` scores the run once (judge finding 1).
    seen.lock().expect("the log").clear();
    let both = scored_agent(help_desk(vec![say("Within 14 days.")], vec![]), options());
    let mut handle = both.run("When are refunds paid?", RunOptions::default()).expect("a run");
    while block_on(handle.next()).is_some() {}
    block_on(handle.result());
    block_on(both.flush());
    assert_eq!(seen.lock().expect("the log").len(), 1);
    // Reading `result` during the iteration has no Rust spelling: `result` takes the handle
    // (divergence D-5).

    seen.lock().expect("the log").clear();
    let refund = || vec![Arc::new(Refund) as Arc<dyn Tool>];
    let script = || {
        vec![
            vec![
                part(json!({ "type": "tool-call", "callId": "c1", "name": "refund",
                    "input": "{\"order\":\"A1\"}" })),
                part(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" } })),
            ],
            say("Refunded."),
        ]
    };
    let approving = scored_agent(help_desk(script(), refund()), options());
    let interrupted: Vec<AgentEvent> = block_on(
        approving.run("Refund order A1.", RunOptions::default()).expect("a run").collect(),
    );
    let Some(AgentEvent::Interrupt { request, state }) =
        interrupted.into_iter().find(|event| matches!(event, AgentEvent::Interrupt { .. }))
    else {
        panic!("the run did not interrupt")
    };
    block_on(approving.flush());
    assert!(seen.lock().expect("the log").is_empty());

    let resumed = scored_agent(help_desk(script()[1..].to_vec(), refund()), options());
    let approved = ApprovalAnswer::Approved { input: None, content: None };
    let answers: Approvals = [(request.request_id.clone(), approved)].into_iter().collect();
    block_on(resumed.resume(&state, answers, RunOptions::default()).expect("a resume").result());
    block_on(resumed.flush());

    let observed: Vec<(EvalCase, Value)> = seen
        .lock()
        .expect("the log")
        .iter()
        .map(|input| (input.case.clone(), json!(input.result.stop_reason)))
        .collect();
    assert_eq!(observed, [(EvalCase::new("run-1"), json!("end"))]);
}
