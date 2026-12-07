// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/limit-the-tokens-of-a-run.test.ts
//!
//! Task: bound what a run may consume: its steps and its input and output tokens, counted from the
//! usage each model call reports, and a caller's own quota applied in a `before_model` hook.
//! lugos counts tokens and never computes money: a price is the caller's policy. A Rust model
//! port cannot throw: a failed model call is an `error` part. A token count is a `u64`, so the
//! reference's negative count is written as a count beyond 2^53 − 1, which the core reads as
//! invalid.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Decision, FinishReason, HookName, Message,
    Middleware, ModelPort, ModelRequest, ModelStreamPart, ReportedUsage, RunOptions, RunResult,
    StopReason, ToolCall, ToolOutput, ToolSpec, UnifiedFinishReason, Usage, UserPart, define_agent,
    request_byte_length,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, object, tool};

/// A tool that echoes its input.
fn echo<C: 'static>() -> Arc<dyn lugos_core::Tool<C>> {
    let mut echo =
        tool("echo", |input: Value, _| future::ready(Ok(ToolOutput::Value(input))).boxed());
    echo.spec.description = "Echo the input.".to_owned();
    echo.arc()
}

fn reported(input: u64, output: u64) -> ReportedUsage {
    ReportedUsage {
        input_tokens: Some(input),
        output_tokens: Some(output),
        ..ReportedUsage::default()
    }
}

/// A reply that asks for the echo tool and reports the given usage, or none.
fn tool_turn(usage: Option<ReportedUsage>) -> Vec<ModelStreamPart> {
    let call =
        ToolCall { call_id: "c".to_owned(), name: "echo".to_owned(), input: "{}".to_owned() };
    vec![
        ModelStreamPart::ToolCall(call),
        ModelStreamPart::Finish {
            finish_reason: FinishReason { unified: UnifiedFinishReason::ToolCalls, raw: None },
            usage,
        },
    ]
}

fn text_turn(text: &str, input_tokens: u64, output_tokens: u64) -> Vec<ModelStreamPart> {
    vec![
        ModelStreamPart::TextDelta { delta: text.to_owned() },
        ModelStreamPart::Finish {
            finish_reason: FinishReason { unified: UnifiedFinishReason::Stop, raw: None },
            usage: Some(reported(input_tokens, output_tokens)),
        },
    ]
}

fn usage_of(events: &[AgentEvent]) -> Vec<Usage> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Usage { usage } => Some(*usage),
            _ => None,
        })
        .collect()
}

fn usage(input: u64, output: u64) -> Usage {
    Usage { input_tokens: input, output_tokens: output, ..Usage::default() }
}

fn budget(max_steps: u64, max_input: Option<u64>, max_output: Option<u64>) -> Budget {
    let mut budget = Budget::new(max_steps);
    budget.max_input_tokens = max_input;
    budget.max_output_tokens = max_output;
    budget
}

/// An agent named `name` with the echo tool.
fn agent_options<C: 'static>(name: &str) -> AgentOptions<C> {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options.tools = vec![echo()];
    options
}

/// Runs `input` to its end; returns its events and its result.
fn events_and_result(agent: &lugos_core::Agent, input: &str) -> (Vec<AgentEvent>, RunResult) {
    let mut run = agent.run(input, RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on((&mut run).collect());
    (events, block_on(run.result()))
}

/// given maxOutputTokens: 100, when model calls use 60 then 40 output tokens, then each request
/// carries the output tokens left and the run ends with budget once none are left, without
/// another model call; a single model call that reports more than maxOutputTokens ends the run
/// with budget after it
#[test]
fn output_tokens_left_bound_each_request() {
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(Some(reported(10, 60))),
        tool_turn(Some(reported(10, 40))),
        text_turn("never sent", 10, 5),
    ]));
    let agent = define_agent(model.clone(), budget(5, None, Some(100)), agent_options("writer"))
        .expect("a valid agent");

    let (_, result) = events_and_result(&agent, "Write a long story.");

    let bounds: Vec<Option<u64>> = model.sent().iter().map(|r| r.max_output_tokens).collect();
    assert_eq!(bounds, [Some(100), Some(40)]);
    assert_eq!(result.stop_reason, Some(StopReason::Budget));
    assert_eq!(result.usage, usage(20, 100));

    // A model call may report more output tokens than were left: the run still counts them all,
    // and stops after that model call with budget, without a model call allowed below one token.
    let over = Arc::new(ScriptedModel::new(vec![
        tool_turn(Some(reported(10, 60))),
        text_turn("never", 10, 5),
    ]));
    let small = define_agent(over.clone(), budget(5, None, Some(20)), agent_options("writer"))
        .expect("a valid agent");
    let (_, overrun) = events_and_result(&small, "Write a long story.");
    let bounds: Vec<Option<u64>> = over.sent().iter().map(|r| r.max_output_tokens).collect();
    assert_eq!(bounds, [Some(20)]);
    assert_eq!(overrun.stop_reason, Some(StopReason::Budget));
    assert_eq!(overrun.usage, usage(10, 60));
}

/// given maxInputTokens equal to the request’s byte length, then one below it, when the run
/// starts, then the first calls the model and the second ends with budget without calling it
#[test]
fn input_tokens_bound_the_request() {
    let question = "Où est ma commande ? 🚚";
    // The request the agent will send: its input bound is request_byte_length of this request.
    let mut planned = ModelRequest::default();
    planned.messages =
        vec![Message::User { content: vec![UserPart::Text { text: question.to_owned() }] }].into();
    let bound = request_byte_length(&planned);

    let fits = Arc::new(ScriptedModel::new(vec![text_turn("Elle arrive jeudi.", 10, 5)]));
    let mut options = AgentOptions::<()>::default();
    options.name = "exact".to_owned();
    let exact =
        define_agent(fits.clone(), budget(1, Some(bound), None), options).expect("a valid agent");
    assert_eq!(events_and_result(&exact, question).1.stop_reason, Some(StopReason::End));
    assert_eq!(fits.sent().len(), 1);
    assert_eq!(request_byte_length(&fits.sent()[0]), bound);

    let short = Arc::new(ScriptedModel::new(vec![text_turn("never sent", 10, 5)]));
    let mut options = AgentOptions::<()>::default();
    options.name = "below".to_owned();
    let below = define_agent(short.clone(), budget(1, Some(bound - 1), None), options)
        .expect("a valid agent");
    assert_eq!(events_and_result(&below, question).1.stop_reason, Some(StopReason::Budget));
    assert_eq!(short.sent().len(), 0);
}

/// given a request, when requestByteLength measures it, then it is the UTF-8 byte length of its
/// JSON text without the signal
#[test]
fn request_byte_length_is_the_utf8_length_of_its_json() {
    // A Rust request carries no signal: its JSON text is all of it.
    let mut request = ModelRequest::default();
    request.messages = vec![
        Message::System { content: "Réponds en français.".to_owned() },
        Message::User { content: vec![UserPart::Text { text: "Bonjour 👋".to_owned() }] },
        serde_json::from_value(json!({
            "role": "assistant", "content": [{ "type": "text", "text": "Bonjour !" }]
        }))
        .expect("an assistant message"),
    ]
    .into();
    request.tools = vec![ToolSpec {
        name: "echo".to_owned(),
        description: "Écho.".to_owned(),
        input_schema: object(json!({ "type": "object" })),
    }];
    request.max_output_tokens = Some(64);
    let utf8 = serde_json::to_string(&request).expect("a request has a JSON form").len();

    assert_eq!(request_byte_length(&request), u64::try_from(utf8).expect("small"));
    request.messages = Vec::new().into();
    let empty = serde_json::to_string(&request).expect("a request has a JSON form").len();
    assert_eq!(request_byte_length(&request), u64::try_from(empty).expect("small"));
}

/// given a model that reports no usage, or a count that is not a non-negative integer, when the
/// model call ends, then the missing count is charged at its worst case and the usage is
/// estimated, also in the run total
#[test]
fn unreported_counts_are_charged_at_their_worst_case() {
    let invalid = 1_u64 << 53;
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(None),
        tool_turn(Some(reported(invalid, 3))),
        text_turn("Done.", 10, 5),
    ]));
    let agent = define_agent(model.clone(), Budget::new(3), agent_options("opaque"))
        .expect("a valid agent");

    let (events, result) = events_and_result(&agent, "Go.");

    let sent = model.sent();
    let estimated = |input: u64, output: u64| Usage { estimated: true, ..usage(input, output) };
    assert_eq!(
        usage_of(&events),
        [
            // No usage: the input bound of the request, and the output tokens it allowed (none
            // without an output limit; with one, the tokens left, as its max_output_tokens).
            estimated(request_byte_length(&sent[0]), 0),
            // An invalid input count is not trusted: its worst case replaces it.
            estimated(request_byte_length(&sent[1]), 3),
            usage(10, 5),
        ]
    );
    assert!(result.usage.estimated);
    assert_eq!(result.usage.output_tokens, 8);
}

/// A model whose only part is an error, sent or not.
struct Failing(Option<bool>);

impl ModelPort for Failing {
    fn id(&self) -> &str {
        "test:failing"
    }

    fn stream(&self, _request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let message = if self.0.is_none() { "connection reset" } else { "connection refused" };
        let error = json!({ "name": "Error", "message": message });
        stream::iter([ModelStreamPart::Error { error, request_sent: self.0 }]).boxed()
    }
}

/// given a model call that fails before its request was sent, and one that fails after, when the
/// run handles them, then the first is not charged and the second is charged at its worst case
/// before run.error
#[test]
fn a_model_call_is_charged_only_once_its_request_was_sent() {
    let mut options = AgentOptions::<()>::default();
    options.name = "unsent".to_owned();
    let unsent =
        define_agent(Arc::new(Failing(Some(false))), Budget::new(1), options).expect("valid");
    let (events, result) = events_and_result(&unsent, "Hi");
    assert_eq!(usage_of(&events), []);
    assert_eq!(result.usage, usage(0, 0));
    match events.last() {
        Some(AgentEvent::RunError { error }) => assert_eq!(error.message, "connection refused"),
        other => panic!("expected run.error, got {other:?}"),
    }

    let mut options = AgentOptions::<()>::default();
    options.name = "sent".to_owned();
    let sent =
        define_agent(Arc::new(Failing(None)), budget(1, None, Some(20)), options).expect("valid");
    let (events, _) = events_and_result(&sent, "Hi");
    assert!(matches!(
        events[events.len() - 2..],
        [AgentEvent::Usage { .. }, AgentEvent::RunError { .. }]
    ));
    let charged = usage_of(&events)[0];
    assert_eq!((charged.output_tokens, charged.estimated), (20, true));
}

/// The caller's own value: its monthly quota of output tokens.
struct Quota {
    quota: u64,
}

/// given a caller quota in beforeModel that denies once 12 output tokens are used, when the run
/// steps, then each hook sees the usage counted so far and the run ends with denied
#[test]
fn a_caller_quota_in_before_model() {
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(Some(reported(10, 7))),
        tool_turn(Some(reported(20, 7))),
        text_turn("never sent", 10, 5),
    ]));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let record = Arc::clone(&seen);
    let mut quota = Middleware::<Quota>::default();
    quota.before_model =
        Some(Arc::new(move |ctx| -> BoxFuture<'static, Result<Decision, BoxError>> {
            record.lock().expect("unpoisoned").push(ctx.usage);
            let decision = if ctx.usage.output_tokens >= ctx.context.quota {
                Decision::Deny { reason: "monthly quota reached".to_owned() }
            } else {
                Decision::Proceed
            };
            future::ready(Ok(decision)).boxed()
        }));
    let mut options = agent_options::<Quota>("metered");
    options.middleware = vec![quota];
    let agent = define_agent(model.clone(), Budget::new(5), options).expect("a valid agent");

    let mut run = agent.run("Go.", RunOptions::new(Quota { quota: 12 })).expect("the run starts");
    let events: Vec<AgentEvent> = block_on((&mut run).collect());

    assert_eq!(*seen.lock().expect("unpoisoned"), [usage(0, 0), usage(10, 7), usage(30, 14)]);
    assert_eq!(model.sent().len(), 2);
    assert_eq!(
        events[events.len() - 2..],
        [
            AgentEvent::Decision {
                hook: HookName::BeforeModel,
                decision: Decision::Deny { reason: "monthly quota reached".to_owned() },
            },
            AgentEvent::RunFinished { stop_reason: StopReason::Denied, output: None },
        ]
    );
    assert_eq!(block_on(run.result()).usage, usage(30, 14));
}
