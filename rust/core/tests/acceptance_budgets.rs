// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/budgets.test.ts
//!
//! Budgets. A Rust model port cannot throw: a model call that fails is an `error` part, with
//! `request_sent: Some(false)` when the request never left (the reference's `requestSent: false`
//! on a thrown error or an error part alike). A token count is a `u64`, so the reference's `NaN`,
//! negative and fractional counts are written as the closest values a `ReportedUsage` can hold:
//! an absent count, and a count beyond 2^53 − 1, which the core reads as invalid.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, BoxError, Budget, Decision, FinishReason, Message, Middleware, ModelPort,
    ModelRequest, ModelStreamPart, ReportedUsage, RunOptions, RunResult, StopReason, ToolSpec,
    UnifiedFinishReason, Usage, UserPart, define_agent, request_byte_length,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, Seeded, object, returning, settings, text, text_turn};

fn reported(input: u64, output: u64) -> ReportedUsage {
    ReportedUsage {
        input_tokens: Some(input),
        output_tokens: Some(output),
        ..ReportedUsage::default()
    }
}

fn usage(input: u64, output: u64) -> Usage {
    Usage { input_tokens: input, output_tokens: output, ..Usage::default() }
}

/// A reply that calls `look`, with the given usage or none.
fn look_turn(call_id: &str, usage: Option<ReportedUsage>) -> Vec<ModelStreamPart> {
    vec![
        ModelStreamPart::ToolCall(lugos_core::ToolCall {
            call_id: call_id.to_owned(),
            name: "look".to_owned(),
            input: "{}".to_owned(),
        }),
        ModelStreamPart::Finish {
            finish_reason: FinishReason { unified: UnifiedFinishReason::ToolCalls, raw: None },
            usage,
        },
    ]
}

/// The input bound of a request: its byte length without the output bound.
fn input_bound(request: &ModelRequest) -> u64 {
    let mut request = request.clone();
    request.max_output_tokens = None;
    request_byte_length(&request)
}

fn usages(events: &[AgentEvent]) -> Vec<Usage> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Usage { usage } => Some(*usage),
            _ => None,
        })
        .collect()
}

/// Runs an agent with `look` on `model` and `budget`; returns its events and its result.
fn run_look(
    model: Arc<dyn ModelPort>,
    budget: Budget,
    middleware: Vec<Middleware>,
) -> (Vec<AgentEvent>, RunResult) {
    let mut options = settings::<()>("a");
    options.tools = vec![returning("look", json!("seen")).arc()];
    options.middleware = middleware;
    let agent = define_agent(model, budget, options).expect("a valid agent");
    let mut run = agent.run("Go", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on((&mut run).collect());
    (events, block_on(run.result()))
}

fn budget(max_steps: u64, max_input: Option<u64>, max_output: Option<u64>) -> Budget {
    let mut budget = Budget::new(max_steps);
    budget.max_input_tokens = max_input;
    budget.max_output_tokens = max_output;
    budget
}

/// FR-B1: given maxOutputTokens: 100 with 60 already used, when the next request is built, then its
/// maxOutputTokens is 40, and with 100 used the run ends with budget and the model is not called
#[test]
fn output_tokens_left_bound_the_next_request() {
    let used60 = Arc::new(ScriptedModel::new(vec![
        look_turn("c1", Some(reported(10, 60))),
        text_turn(&["ok"], 10, 5),
    ]));
    let (_, first) = run_look(used60.clone(), budget(5, None, Some(100)), Vec::new());
    let bounds: Vec<Option<u64>> =
        used60.sent().iter().map(|request| request.max_output_tokens).collect();
    assert_eq!(bounds, [Some(100), Some(40)]);
    assert_eq!(first.stop_reason, Some(StopReason::End));

    let used100 = Arc::new(ScriptedModel::new(vec![
        look_turn("c1", Some(reported(10, 100))),
        text(&["never"]),
    ]));
    let (_, second) = run_look(used100.clone(), budget(5, None, Some(100)), Vec::new());
    assert_eq!(used100.sent().len(), 1);
    assert_eq!(second.stop_reason, Some(StopReason::Budget));
}

/// FR-B2: given maxInputTokens equal to requestByteLength(request), then 1 below it, when the step
/// starts, then equal calls the model, and one below ends the run with budget without calling the
/// model
#[test]
fn input_tokens_bound_the_request() {
    let user = Message::User { content: vec![UserPart::Text { text: "Go".to_owned() }] };
    let mut request = ModelRequest::default();
    request.messages = vec![user].into();
    let bound = request_byte_length(&request);
    let run = |max_input: u64| {
        let model = Arc::new(ScriptedModel::new(vec![text_turn(&["ok"], 10, 1)]));
        let agent =
            define_agent(model.clone(), budget(1, Some(max_input), None), settings::<()>("a"))
                .expect("a valid agent");
        let events: Vec<AgentEvent> =
            block_on(agent.run("Go", RunOptions::default()).expect("the run starts").collect());
        (model, events)
    };

    let (model, events) = run(bound);
    assert_eq!(model.sent().iter().map(request_byte_length).collect::<Vec<_>>(), [bound]);
    assert_eq!(
        events.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::End, output: Some(json!("ok")) })
    );

    let (model, events) = run(bound - 1);
    assert_eq!(model.sent().len(), 0);
    assert_eq!(
        events,
        [
            AgentEvent::RunStarted {
                run_id: "id-1".to_owned(),
                agent: "a".to_owned(),
                model: Some("test:scripted".to_owned()),
            },
            AgentEvent::RunFinished { stop_reason: StopReason::Budget, output: None },
        ]
    );
}

/// FR-B3: given a caller quota policy in beforeModel that denies once the usage in its hook context
/// reaches a threshold, when the run steps, then each hook context carries the usage of the usage
/// events before it, the model call past the threshold is not made, and the run ends with denied
#[test]
fn a_quota_policy_in_before_model() {
    let model = Arc::new(ScriptedModel::new(vec![
        look_turn("c1", Some(reported(10, 30))),
        look_turn("c2", None),
        text(&["never"]),
    ]));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let record = Arc::clone(&seen);
    // The caller's policy: here a token quota; a money cap multiplies the counts by its own prices.
    let mut quota = Middleware::default();
    quota.before_model =
        Some(Arc::new(move |ctx| -> BoxFuture<'static, Result<Decision, BoxError>> {
            record.lock().expect("unpoisoned").push(ctx.usage);
            let decision = if ctx.usage.output_tokens >= 50 {
                Decision::Deny { reason: "quota reached".to_owned() }
            } else {
                Decision::Proceed
            };
            future::ready(Ok(decision)).boxed()
        }));

    let (events, result) = run_look(model.clone(), budget(5, None, Some(100)), vec![quota]);

    let seen = seen.lock().expect("unpoisoned").clone();
    assert_eq!(seen[..2], [usage(0, 0), usage(10, 30)]);
    let unreported = &model.sent()[1];
    let estimated = Usage { estimated: true, ..usage(input_bound(unreported), 70) };
    assert_eq!(usages(&events), [usage(10, 30), estimated]);
    let total = Usage { estimated: true, ..usage(10 + input_bound(unreported), 100) };
    assert_eq!(seen, [usage(0, 0), usage(10, 30), total]);
    assert_eq!(model.sent().len(), 2);
    assert_eq!(
        serde_json::to_value(&events[events.len() - 2..]).expect("JSON"),
        json!([
            { "type": "decision", "hook": "beforeModel", "decision": { "kind": "deny", "reason": "quota reached" } },
            { "type": "run.finished", "stopReason": "denied" },
        ])
    );
    assert_eq!(result.usage, total);
}

/// FR-B4: given any model, when each model call ends, then a usage event carries its tokens and
/// RunResult.usage is their sum
#[test]
fn usage_events_and_their_sum() {
    let model = Arc::new(ScriptedModel::new(vec![
        look_turn("c1", Some(reported(10, 5))),
        text_turn(&["ok"], 20, 7),
    ]));
    let (events, result) = run_look(model, Budget::new(2), Vec::new());
    assert_eq!(usages(&events), [usage(10, 5), usage(20, 7)]);
    assert_eq!(
        serde_json::to_value(result).expect("JSON"),
        json!({ "output": "ok", "usage": { "inputTokens": 30, "outputTokens": 12 }, "stopReason": "end" })
    );
}

/// A model that records its requests, streams a delta, then fails with `error`.
struct FailingModel {
    requests: Mutex<Vec<ModelRequest>>,
    error: ModelStreamPart,
}

impl ModelPort for FailingModel {
    fn id(&self) -> &str {
        "test:failing"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.requests.lock().expect("unpoisoned").push(request);
        let delta = ModelStreamPart::TextDelta { delta: "Hel".to_owned() };
        stream::iter([delta, self.error.clone()]).boxed()
    }
}

fn error_part(message: &str, request_sent: Option<bool>) -> ModelStreamPart {
    ModelStreamPart::Error { error: json!({ "name": "Error", "message": message }), request_sent }
}

/// FR-B4: given any model, when a model call fails after it was sent, then a usage event with its
/// worst case precedes run.error
#[test]
fn a_failed_model_call_is_charged_its_worst_case() {
    let failing = Arc::new(FailingModel {
        requests: Mutex::new(Vec::new()),
        error: error_part("connection reset", None),
    });
    let part = Arc::new(ScriptedModel::new(vec![vec![error_part("cut", None)]]));
    let run_with = |model: Arc<dyn ModelPort>| {
        let agent = define_agent(model, budget(1, None, Some(50)), settings::<()>("a"))
            .expect("a valid agent");
        block_on(
            agent
                .run("Go", RunOptions::default())
                .expect("the run starts")
                .collect::<Vec<AgentEvent>>(),
        )
    };
    let first = run_with(failing.clone());
    let second = run_with(part.clone());
    let sent = [failing.requests.lock().expect("unpoisoned")[0].clone(), part.sent()[0].clone()];
    for (events, request) in [(first, &sent[0]), (second, &sent[1])] {
        let worst = Usage { estimated: true, ..usage(input_bound(request), 50) };
        let kinds: Vec<serde_json::Value> =
            events[events.len() - 2..].iter().map(|event| json!(event)["type"].clone()).collect();
        assert_eq!(kinds, [json!("usage"), json!("run.error")]);
        assert_eq!(usages(&events), [worst]);
    }

    // A failure before any model call charges nothing.
    let unused = Arc::new(ScriptedModel::new(vec![text(&["never"])]));
    let mut throwing = Middleware::default();
    throwing.before_model =
        Some(Arc::new(|_| future::ready(Err::<Decision, BoxError>("hook failed".into())).boxed()));
    let mut options = settings::<()>("a");
    options.middleware = vec![throwing];
    let agent = define_agent(unused.clone(), Budget::new(1), options).expect("a valid agent");
    let refused: Vec<AgentEvent> =
        block_on(agent.run("Go", RunOptions::default()).expect("the run starts").collect());
    assert_eq!(unused.sent().len(), 0);
    assert!(usages(&refused).is_empty());
    assert!(matches!(refused.last(), Some(AgentEvent::RunError { .. })));
}

/// FR-B7: given a model port whose error part carries requestSent: false, and one without the
/// flag, when the model call fails, then the first charges nothing and emits no usage event; the
/// second is charged at its worst case before run.error
#[test]
fn an_unsent_request_is_not_charged() {
    let run_with = |model: Arc<ScriptedModel>| {
        let agent = define_agent(model, budget(1, None, Some(50)), settings::<()>("a"))
            .expect("a valid agent");
        let mut run = agent.run("Go", RunOptions::default()).expect("the run starts");
        let events: Vec<AgentEvent> = block_on((&mut run).collect());
        (events, block_on(run.result()))
    };
    // The reference's error part and its rejected stream are one case here: a stream cannot throw.
    let not_sent =
        Arc::new(ScriptedModel::new(vec![vec![error_part("no credential", Some(false))]]));
    let (events, result) = run_with(not_sent);
    let kinds: Vec<serde_json::Value> =
        events.iter().map(|event| json!(event)["type"].clone()).collect();
    assert_eq!(kinds, [json!("run.started"), json!("step.started"), json!("run.error")]);
    assert_eq!(result.usage, usage(0, 0));

    let sent = Arc::new(ScriptedModel::new(vec![vec![error_part("cut", None)]]));
    let (events, _) = run_with(sent.clone());
    let worst = Usage { estimated: true, ..usage(input_bound(&sent.sent()[0]), 50) };
    assert_eq!(
        serde_json::to_value(&events[events.len() - 2..]).expect("JSON"),
        json!([
            { "type": "usage", "usage": worst },
            { "type": "run.error", "error": { "name": "Error", "message": "cut" } },
        ])
    );
}

#[derive(Debug, Clone, Copy)]
struct GeneratedTurn {
    tool: bool,
    usage: Option<(u64, u64)>,
    /// The reply reports its scripted output even beyond the request's bound.
    ignores_bound: bool,
}

#[derive(Debug)]
struct Scenario {
    budget: Budget,
    turns: Vec<GeneratedTurn>,
}

fn generate(random: &mut Seeded) -> Scenario {
    let max_steps = random.int(1, 6);
    let max_input = if random.chance(0.4) { Some(random.int(100, 1500)) } else { None };
    let max_output = if random.chance(0.6) { Some(random.int(0, 120)) } else { None };
    let turns = (0..max_steps)
        .map(|_| {
            let tool = random.chance(0.75);
            if !random.chance(0.7) {
                return GeneratedTurn { tool, usage: None, ignores_bound: false };
            }
            let usage = Some((random.int(1, 60), random.int(1, 60)));
            GeneratedTurn { tool, usage, ignores_bound: random.chance(0.2) }
        })
        .collect();
    Scenario { budget: budget(max_steps, max_input, max_output), turns }
}

/// A model that follows its script and honours the request's output bound, unless told not to.
struct GeneratedModel {
    turns: Vec<GeneratedTurn>,
    requests: Mutex<Vec<ModelRequest>>,
}

impl ModelPort for GeneratedModel {
    fn id(&self) -> &str {
        "test:generated"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut requests = self.requests.lock().expect("unpoisoned");
        let turn = self.turns.get(requests.len()).copied();
        let bound = request.max_output_tokens;
        requests.push(request);
        let call = requests.len();
        let Some(turn) = turn else {
            return stream::iter([error_part(&format!("unscripted model call {call}"), None)])
                .boxed();
        };
        let first = if turn.tool {
            ModelStreamPart::ToolCall(lugos_core::ToolCall {
                call_id: format!("c{call}"),
                name: "look".to_owned(),
                input: "{}".to_owned(),
            })
        } else {
            ModelStreamPart::TextDelta { delta: "done".to_owned() }
        };
        let unified =
            if turn.tool { UnifiedFinishReason::ToolCalls } else { UnifiedFinishReason::Stop };
        let usage = turn.usage.map(|(input, output)| {
            let output = match (turn.ignores_bound, bound) {
                (false, Some(bound)) => output.min(bound),
                _ => output,
            };
            reported(input, output)
        });
        let finish =
            ModelStreamPart::Finish { finish_reason: FinishReason { unified, raw: None }, usage };
        stream::iter([first, finish]).boxed()
    }
}

struct Expected {
    stop: StopReason,
    sent: Vec<Option<u64>>,
    excess: u64,
}

/// The expected stop and output bounds of a scenario, computed from ADR 0002, section 3, without
/// the core: byte lengths of the request's JSON text written by `serde_json` over plain values.
/// `excess` sums the output tokens that replies reported beyond their request's bound.
fn oracle(scenario: &Scenario) -> Expected {
    let spec = ToolSpec {
        name: "look".to_owned(),
        description: "The look tool.".to_owned(),
        input_schema: object(json!({ "type": "object" })),
    };
    let mut messages =
        vec![json!({ "role": "user", "content": [{ "type": "text", "text": "Go" }] })];
    let (mut input, mut output, mut excess) = (0_u64, 0_u64, 0_u64);
    let mut sent = Vec::new();
    let budget = scenario.budget;
    for step in 0.. {
        let done =
            |stop, sent: &Vec<Option<u64>>, excess| Expected { stop, sent: sent.clone(), excess };
        if step >= budget.max_steps {
            return done(StopReason::MaxSteps, &sent, excess);
        }
        let request = json!({ "messages": messages, "tools": [spec], "toolChoice": "auto", "responseFormat": { "type": "text" } });
        let bound = serde_json::to_vec(&request).expect("JSON").len() as u64;
        if budget.max_input_tokens.is_some_and(|max| input + bound > max) {
            return done(StopReason::Budget, &sent, excess);
        }
        let allowed = budget.max_output_tokens.map(|max| max.saturating_sub(output));
        if allowed == Some(0) {
            return done(StopReason::Budget, &sent, excess);
        }
        sent.push(allowed);
        let turn = scenario.turns[usize::try_from(step).expect("a small step")];
        let (input_tokens, output_tokens) = match turn.usage {
            Some((reported_input, reported_output)) => {
                let reported_output = match (turn.ignores_bound, allowed) {
                    (false, Some(allowed)) => reported_output.min(allowed),
                    _ => reported_output,
                };
                (reported_input, reported_output)
            }
            None => (bound, allowed.unwrap_or(0)),
        };
        input += input_tokens;
        output += output_tokens;
        excess += allowed.map_or(0, |allowed| output_tokens.saturating_sub(allowed));
        if !turn.tool {
            return done(StopReason::End, &sent, excess);
        }
        let call_id = format!("c{}", step + 1);
        messages.push(json!({ "role": "assistant", "content": [{ "type": "tool-call", "callId": call_id, "name": "look", "input": "{}" }] }));
        messages.push(json!({ "role": "tool", "content": [{ "type": "tool-result", "callId": call_id, "name": "look", "kind": "value", "output": "seen" }] }));
    }
    unreachable!("the loop returns")
}

/// FR-B5: given 200 scripts and budgets generated from a fixed seed, some of whose replies ignore
/// the output bound, each with its expected stop computed independently of the core, when they
/// run, then every run stops with its expected reason, no model call starts without fitting the
/// remaining token limits, and the totals exceed a limit only by what a reply reported beyond its
/// bound
#[test]
fn generated_budgets_hold() {
    let mut random = Seeded::new(20_261_129);
    let mut stops = std::collections::BTreeSet::new();
    let mut overruns = 0;
    for index in 0..200 {
        let scenario = generate(&mut random);
        let expected = oracle(&scenario);
        let model = Arc::new(GeneratedModel {
            turns: scenario.turns.clone(),
            requests: Mutex::new(Vec::new()),
        });

        let (_, result) = run_look(model.clone(), scenario.budget, Vec::new());

        let label = format!("case {index}: {scenario:?}");
        assert_eq!(result.stop_reason, Some(expected.stop), "{label}");
        let bounds: Vec<Option<u64>> = model
            .requests
            .lock()
            .expect("unpoisoned")
            .iter()
            .map(|request| request.max_output_tokens)
            .collect();
        assert_eq!(bounds, expected.sent, "{label}");
        if let Some(max) = scenario.budget.max_input_tokens {
            assert!(result.usage.input_tokens <= max, "{label}");
        }
        if let Some(max) = scenario.budget.max_output_tokens {
            assert!(result.usage.output_tokens <= max + expected.excess, "{label}");
            if result.usage.output_tokens > max {
                overruns += 1;
            }
        }
        stops.insert(json!(expected.stop).as_str().unwrap_or_default().to_owned());
    }
    assert_eq!(stops.into_iter().collect::<Vec<_>>(), ["budget", "end", "max_steps"]);
    assert!(overruns > 0);
}

/// FR-B6: given a model that reports no usage, or counts that are not non-negative integers, when
/// the model call ends, then each missing or invalid count is charged at its worst case, the usage
/// event has estimated: true, and the token limits hold
#[test]
fn missing_or_invalid_counts_are_charged_their_worst_case() {
    let unsafe_count = 1_u64 << 53;
    let invalid_input = ReportedUsage {
        input_tokens: Some(unsafe_count),
        output_tokens: Some(7),
        ..ReportedUsage::default()
    };
    let invalid_both = ReportedUsage {
        input_tokens: Some(unsafe_count),
        output_tokens: Some(unsafe_count),
        ..ReportedUsage::default()
    };
    let run_with = |turns: Vec<Vec<ModelStreamPart>>| {
        let model = Arc::new(ScriptedModel::new(turns));
        let (events, result) = run_look(model.clone(), budget(10, None, Some(100)), Vec::new());
        let bounds: Vec<(u64, Option<u64>)> = model
            .sent()
            .iter()
            .map(|request| (input_bound(request), request.max_output_tokens))
            .collect();
        (usages(&events), result, bounds)
    };

    let (missing, result, bound) = run_with(vec![
        look_turn("c1", Some(reported(10, 5))),
        look_turn("c2", None),
        look_turn("c3", None),
    ]);
    let worst = Usage { estimated: true, ..usage(bound[1].0, bound[1].1.unwrap_or_default()) };
    assert_eq!(missing, [usage(10, 5), worst]);
    assert_eq!(bound[1].1, Some(95));
    assert_eq!(result.stop_reason, Some(StopReason::Budget));
    assert_eq!((result.usage.output_tokens, result.usage.estimated), (100, true));

    let (wrong, result, bound) = run_with(vec![
        look_turn("c1", Some(reported(10, 5))),
        look_turn("c2", Some(invalid_input)),
        look_turn("c3", Some(invalid_both)),
    ]);
    assert_eq!(
        wrong,
        [
            usage(10, 5),
            Usage { estimated: true, ..usage(bound[1].0, 7) },
            Usage { estimated: true, ..usage(bound[2].0, 88) },
        ]
    );
    assert_eq!(result.stop_reason, Some(StopReason::Budget));
    assert_eq!((result.usage.output_tokens, result.usage.estimated), (100, true));
}
