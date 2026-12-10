// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/acceptance/retrying.test.ts
//!
//! FR-RES20 to FR-RES22 (ADR 0015, section 9): `retrying` runs an idempotent tool again with the
//! same context after an error, `tool_failed` or `tool_timeout`, and leaves any other tool
//! unchanged. A Rust tool declares `idempotent` as a `bool`, so "absent" is `false`; a throw is an
//! `Err`; an abort signal has no reason, so a sleep that stops on abort returns its own error.
//! `max_retries` is a `u32` and lugos has no timer, so the policy always names its `sleep`
//! (divergence D-7): the reference's default-sleep case has no counterpart, and the refused
//! counts (-1, 1.5, NaN) do not compile.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{BoxFuture, ready};
use lugos_core::{
    AbortController, AbortSignal, AgentOptions, BoxError, Budget, Effect, Elicitation, RunOptions,
    Tool, ToolContext, ToolElicitation, ToolError, ToolErrorCode, ToolOutput, ToolResult,
    ToolResultKind, define_agent,
};
use lugos_testing::{fake_model, fixed_clock, seeded_random, sequential_ids};
use lugos_tools::{RetryPolicy, ToolDefinition, ToolInputSchema, define_tool, retrying};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{call_turn, collect, fixture, lines_of, results_in, text_turn};

#[derive(Debug, Clone, Copy, PartialEq)]
enum Outcome {
    Throw,
    ToolFailed,
    ToolTimeout,
    Value,
}

const OUTCOMES: [Outcome; 4] =
    [Outcome::Throw, Outcome::ToolFailed, Outcome::ToolTimeout, Outcome::Value];
const EFFECTS: [Effect; 3] = [Effect::Read, Effect::Write, Effect::External];

/// What `execute` does for one outcome; a throw is an error named after its attempt.
fn produce(outcome: Outcome, attempt: usize) -> Result<ToolOutput, String> {
    let failed =
        |code| ToolOutput::Error(ToolError::new(code, format!("attempt {attempt} failed")));
    match outcome {
        Outcome::Throw => Err(format!("attempt {attempt} threw")),
        Outcome::Value => Ok(ToolOutput::Value(json!({ "attempt": attempt }))),
        Outcome::ToolFailed => Ok(failed(ToolErrorCode::ToolFailed)),
        Outcome::ToolTimeout => Ok(failed(ToolErrorCode::ToolTimeout)),
    }
}

/// A settled `execute`, with its error as text.
fn settled(result: Result<ToolOutput, BoxError>) -> Result<ToolOutput, String> {
    result.map_err(|error| error.to_string())
}

/// A policy whose delays are 0 and whose sleep only counts, and its counts.
fn counting_policy(max_retries: u32) -> (RetryPolicy, Arc<[AtomicUsize; 2]>) {
    let seen: Arc<[AtomicUsize; 2]> = Arc::default();
    let (delays, sleeps) = (Arc::clone(&seen), Arc::clone(&seen));
    let policy = RetryPolicy::new(
        max_retries,
        move |_| {
            delays[0].fetch_add(1, Ordering::SeqCst);
            0
        },
        move |_, _| {
            sleeps[1].fetch_add(1, Ordering::SeqCst);
            ready(Ok(())).boxed()
        },
    );
    (policy, seen)
}

fn counts(seen: &[AtomicUsize; 2]) -> (usize, usize) {
    (seen[0].load(Ordering::SeqCst), seen[1].load(Ordering::SeqCst))
}

fn context(signal: AbortSignal) -> ToolContext {
    let mut ctx = ToolContext::new(Arc::new(()), 1, "call-1".to_owned(), "run-1:1:0".to_owned());
    ctx.signal = signal;
    ctx
}

type Execute = Arc<dyn Fn(ToolContext) -> Result<ToolOutput, String> + Send + Sync>;

/// A tool `name` with an object input, whose `execute` is given.
fn tool(name: &str, effect: Effect, idempotent: bool, execute: Execute) -> Arc<dyn Tool> {
    let schema = json!({ "type": "object" }).as_object().cloned().expect("an object");
    let mut definition = ToolDefinition::new(
        name,
        "Look a record up.",
        ToolInputSchema::new(schema, Ok),
        effect,
        move |_: Value, ctx| ready(execute(ctx).map_err(BoxError::from)).boxed(),
    );
    definition.idempotent = idempotent;
    define_tool(definition).expect("a valid tool")
}

/// FR-RES20: given 200 tools generated with seededRandom(1212), idempotent absent or false, any
/// effect, any outcome and any policy with maxRetries in 0 to 5, when retrying wraps each and one
/// tool call runs through an agent, then retrying returns the tool itself and execute runs exactly
/// once per tool call
#[test]
fn a_tool_that_is_not_idempotent_is_never_retried() {
    let mut random = seeded_random(1212);
    for index in 0..200 {
        let outcome = *random.pick(&OUTCOMES).expect("an outcome");
        random.pick(&[None, Some(false)]).expect("absent or false"); // both are `false` in Rust
        let max_retries = u32::try_from(random.int(0, 5)).expect("a count");
        let (policy, seen) = counting_policy(max_retries);
        let executions = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&executions);
        let effect = *random.pick(&EFFECTS).expect("an effect");
        let lookup = tool(
            "lookup",
            effect,
            false,
            Arc::new(move |_| produce(outcome, count.fetch_add(1, Ordering::SeqCst) + 1)),
        );

        let wrapped = retrying(Arc::clone(&lookup), policy);
        let model = fake_model(vec![
            call_turn(&[("call-1", "lookup", json!({}))], None),
            text_turn("Done.", None),
        ]);
        let mut options = AgentOptions::default();
        options.name = "records".to_owned();
        options.tools = vec![Arc::clone(&wrapped)];
        let agent = define_agent(Arc::new(model), Budget::new(3), options).expect("an agent");
        block_on(agent.run("Look it up.", RunOptions::default()).expect("a run").result());

        let at = format!("case {index}: {outcome:?}, maxRetries {max_retries}");
        assert!(Arc::ptr_eq(&wrapped, &lookup), "{at}");
        assert_eq!(executions.load(Ordering::SeqCst), 1, "{at}");
        assert_eq!(counts(&seen), (0, 0), "{at}");
    }
}

/// FR-RES21: given an idempotent tool that returns tool_failed, throws, then returns a value,
/// maxRetries 3 and a recording delayMs and sleep, when one tool call runs, then the result is the
/// value, execute ran 3 times with equal idempotencyKey and callId, delayMs received 1 then 2, and
/// sleep received their values and ctx.signal
#[test]
fn an_idempotent_tool_is_retried_with_the_same_context() {
    let contexts: Arc<Mutex<Vec<(String, String, AbortSignal)>>> = Arc::default();
    let attempts: Arc<Mutex<Vec<u32>>> = Arc::default();
    let sleeps: Arc<Mutex<Vec<(u64, AbortSignal)>>> = Arc::default();
    let seen = Arc::clone(&contexts);
    let schema = json!({ "type": "object", "properties": { "bookId": { "type": "string" } }, "required": ["bookId"] });
    let input =
        ToolInputSchema::new(schema.as_object().cloned().expect("an object"), |value| match value
            .get("bookId")
        {
            Some(Value::String(book)) => Ok(json!({ "bookId": book })),
            _ => Err(vec!["bookId must be a string".to_owned()]),
        });
    let mut definition = ToolDefinition::new(
        "reserve",
        "Reserve a book.",
        input,
        Effect::External,
        move |_: Value, ctx: ToolContext| {
            let mut seen = seen.lock().expect("unpoisoned");
            seen.push((ctx.idempotency_key.clone(), ctx.call_id.clone(), ctx.signal.clone()));
            let output = match seen.len() {
                1 => Ok(ToolOutput::Error(ToolError::new(
                    ToolErrorCode::ToolFailed,
                    "the catalogue is busy",
                ))),
                2 => Err(BoxError::from("connection reset")),
                n => Ok(ToolOutput::Value(json!({ "reserved": true, "attempts": n }))),
            };
            ready(output).boxed()
        },
    );
    definition.idempotent = true;
    let (delays, waits) = (Arc::clone(&attempts), Arc::clone(&sleeps));
    let policy = RetryPolicy::new(
        3,
        move |attempt| {
            delays.lock().expect("unpoisoned").push(attempt);
            u64::from(attempt) * 100
        },
        move |ms, signal| {
            waits.lock().expect("unpoisoned").push((ms, signal));
            ready(Ok(())).boxed()
        },
    );
    let wrapped = retrying(define_tool(definition).expect("a valid tool"), policy);
    let model = fake_model(vec![
        call_turn(&[("call-1", "reserve", json!({ "bookId": "b-7" }))], None),
        text_turn("Reserved.", None),
    ]);
    let mut options = AgentOptions::default();
    options.name = "library".to_owned();
    options.tools = vec![wrapped];
    options.clock = Some(Arc::new(fixed_clock(0, 1)));
    options.ids = Some(Arc::new(sequential_ids("id-")));
    let agent = define_agent(Arc::new(model), Budget::new(3), options).expect("an agent");
    let controller = AbortController::new();
    let mut run_options = RunOptions::default();
    run_options.signal = Some(controller.signal());

    let events = collect(agent.run("Reserve b-7.", run_options).expect("a run"));

    let value = json!({ "reserved": true, "attempts": 3 });
    let reserved = ToolResult {
        call_id: "call-1".to_owned(),
        name: "reserve".to_owned(),
        kind: ToolResultKind::Value,
        output: value,
        content: None,
    };
    assert_eq!(results_in(&events), [reserved]);
    let contexts = contexts.lock().expect("unpoisoned");
    assert_eq!(contexts.len(), 3);
    for (key, call_id, _) in contexts.iter() {
        assert_eq!((key, call_id.as_str()), (&contexts[0].0, "call-1"));
    }
    assert_eq!(*attempts.lock().expect("unpoisoned"), [1, 2]);
    let sleeps = sleeps.lock().expect("unpoisoned");
    assert_eq!(sleeps.iter().map(|(ms, _)| *ms).collect::<Vec<_>>(), [100, 200]);
    // The signal each sleep received is the tool call's: the run's, which fires on abort.
    controller.abort();
    assert!(sleeps.iter().all(|(_, signal)| signal.is_aborted()));
    assert!(contexts.iter().all(|(_, _, signal)| signal.is_aborted()));
    assert_eq!(lines_of(&events), fixture("retrying/failed-threw-then-value"));
}

/// FR-RES21: given the FR-RES20 cases with idempotent: true and a script of outcomes per attempt,
/// when one tool call runs, then execute runs at most 1 + maxRetries times with equal
/// idempotencyKey and callId, and the last outcome is the one returned or thrown
#[test]
fn the_last_outcome_is_returned() {
    let mut random = seeded_random(1212);
    for index in 0..200 {
        let max_retries = random.int(0, 5);
        let script: Vec<Outcome> =
            (0..=max_retries).map(|_| *random.pick(&OUTCOMES).expect("an outcome")).collect();
        let (policy, seen) = counting_policy(u32::try_from(max_retries).expect("a count"));
        let contexts: Arc<Mutex<Vec<(String, String)>>> = Arc::default();
        let produced: Arc<Mutex<Vec<Result<ToolOutput, String>>>> = Arc::default();
        let (record, outcomes, plan) =
            (Arc::clone(&contexts), Arc::clone(&produced), script.clone());
        let effect = *random.pick(&EFFECTS).expect("an effect");
        let lookup = tool(
            "lookup",
            effect,
            true,
            Arc::new(move |ctx| {
                let mut record = record.lock().expect("unpoisoned");
                record.push((ctx.idempotency_key.clone(), ctx.call_id.clone()));
                let attempt = record.len();
                let outcome =
                    produce(plan.get(attempt - 1).copied().unwrap_or(Outcome::Value), attempt);
                outcomes.lock().expect("unpoisoned").push(outcome.clone());
                outcome
            }),
        );

        let result = settled(block_on(
            retrying(lookup, policy).execute(json!({}), context(AbortSignal::default())),
        ));

        let first_value = script.iter().position(|outcome| *outcome == Outcome::Value);
        let expected = first_value.map_or(script.len(), |at| at + 1);
        let at = format!("case {index}: {script:?}");
        let contexts = contexts.lock().expect("unpoisoned");
        assert_eq!(contexts.len(), expected, "{at}");
        assert!(
            contexts.iter().all(|seen| *seen == ("run-1:1:0".to_owned(), "call-1".to_owned())),
            "{at}"
        );
        assert_eq!(counts(&seen), (expected - 1, expected - 1), "{at}");
        assert_eq!(Some(&result), produced.lock().expect("unpoisoned").last(), "{at}");
    }
}

fn reservable(execute: Execute) -> Arc<dyn Tool> {
    tool("reserve", Effect::External, true, execute)
}

/// FR-RES22: given an idempotent tool returning input_invalid, output_invalid, denied, a
/// toolElicitation or a value, when one tool call runs with maxRetries 3, then each is returned
/// after one execution
#[test]
fn other_outcomes_are_never_retried() {
    let error = |code, message: &str| ToolOutput::Error(ToolError::new(code, message));
    let schema = json!({ "type": "string" }).as_object().cloned().unwrap_or_default();
    let question = Elicitation { message: "Which branch?".to_owned(), requested_schema: schema };
    let returned = [
        error(ToolErrorCode::InputInvalid, "no such book"),
        error(ToolErrorCode::OutputInvalid, "bad record"),
        error(ToolErrorCode::Denied, "not a member"),
        ToolOutput::Elicitation(ToolElicitation::new(question)),
        ToolOutput::Value(json!({ "reserved": true })),
    ];
    for value in returned {
        let (policy, seen) = counting_policy(3);
        let executions = Arc::new(AtomicUsize::new(0));
        let (count, output) = (Arc::clone(&executions), value.clone());
        let reserve = reservable(Arc::new(move |_| {
            count.fetch_add(1, Ordering::SeqCst);
            Ok(output.clone())
        }));
        let result =
            block_on(retrying(reserve, policy).execute(json!({}), context(AbortSignal::default())));
        assert_eq!(settled(result), Ok(value));
        assert_eq!(executions.load(Ordering::SeqCst), 1);
        assert_eq!(counts(&seen), (0, 0));
    }
}

/// FR-RES22: given a failure after which ctx.signal is aborted, when one tool call runs with
/// maxRetries 3, then its last outcome is returned or thrown with no further attempt
#[test]
fn an_abort_after_a_failure_stops_the_retries() {
    for outcome in [Outcome::ToolFailed, Outcome::Throw] {
        let controller = AbortController::new();
        let (policy, seen) = counting_policy(3);
        let executions = Arc::new(AtomicUsize::new(0));
        let (count, abort) = (Arc::clone(&executions), controller.clone());
        let reserve = reservable(Arc::new(move |_| {
            count.fetch_add(1, Ordering::SeqCst);
            abort.abort();
            produce(outcome, 1)
        }));
        let result =
            block_on(retrying(reserve, policy).execute(json!({}), context(controller.signal())));
        assert_eq!(settled(result), produce(outcome, 1));
        assert_eq!(executions.load(Ordering::SeqCst), 1);
        assert_eq!(counts(&seen), (0, 0));
    }
}

/// FR-RES22: given a sleep that rejects with signal.reason, and the default sleep aborted while it
/// waits, when one tool call runs, then the rejection propagates signal.reason and no further
/// attempt runs
#[test]
fn a_sleep_that_fails_ends_the_tool_call() {
    let controller = AbortController::new();
    let executions = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&executions);
    let reserve = reservable(Arc::new(move |_| {
        count.fetch_add(1, Ordering::SeqCst);
        Ok(ToolOutput::Error(ToolError::new(ToolErrorCode::ToolTimeout, "slow")))
    }));
    let abort = controller.clone();
    let rejecting = retrying(
        reserve,
        RetryPolicy::new(
            3,
            |_| 10,
            move |_, _| -> BoxFuture<'static, Result<(), BoxError>> {
                abort.abort();
                ready(Err(BoxError::from("the user left"))).boxed()
            },
        ),
    );
    let result = block_on(rejecting.execute(json!({}), context(controller.signal())));
    assert_eq!(settled(result), Err("the user left".to_owned()));
    assert_eq!(executions.load(Ordering::SeqCst), 1);
}

/// FR-RES22: given a sleep that resolves although ctx.signal aborted while it waited, when one tool
/// call runs, then the last outcome is returned with no further attempt
#[test]
fn a_sleep_that_ignores_the_abort_stops_the_retries() {
    let controller = AbortController::new();
    let executions = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&executions);
    let busy = ToolOutput::Error(ToolError::new(ToolErrorCode::ToolFailed, "busy"));
    let output = busy.clone();
    let reserve = reservable(Arc::new(move |_| {
        count.fetch_add(1, Ordering::SeqCst);
        Ok(output.clone())
    }));
    let abort = controller.clone();
    let careless = retrying(
        reserve,
        RetryPolicy::new(
            3,
            |_| 10,
            move |_, _| {
                abort.abort();
                ready(Ok(())).boxed()
            },
        ),
    );
    let result = block_on(careless.execute(json!({}), context(controller.signal())));
    assert_eq!(settled(result), Ok(busy));
    assert_eq!(executions.load(Ordering::SeqCst), 1);
}
