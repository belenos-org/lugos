// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/usage-details.test.ts
//!
//! Usage details. A count is a `u64`, so the reference's invalid detail counts (`-1`, `1.5`,
//! `"3"`, which a provider may send) are written as the one invalid value a `ReportedUsage` can
//! hold: a count beyond 2^53 − 1, which the core reads as invalid.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, ApprovalAnswer, Approvals, BoxError, Budget, Decision, Effect, FinishReason,
    Middleware, ModelStreamPart, ReportedUsage, RunOptions, SerializedRunState, StopReason,
    ToolCall, UnifiedFinishReason, Usage, define_agent,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, returning, settings, text_turn};

/// A run state serialized by the core at 5769429, before the detail fields existed: a run
/// interrupted for the approval of `send`, after one model call charged 10 input and 5 output
/// tokens.
const STATE_BEFORE_DETAILS: &str = r#"{"version":1,"runId":"id-1","agent":"mailer","messages":[{"role":"user","content":[{"type":"text","text":"Mail ops."}]},{"role":"assistant","content":[{"type":"tool-call","callId":"c1","name":"send","input":"{}"}]}],"step":1,"usage":{"inputTokens":10,"outputTokens":5},"pendingToolCalls":[{"callId":"c1","name":"send","input":"{}"}],"toolResults":[],"approvals":[{"requestId":"id-3","reason":"send needs approval","call":{"callId":"c1","name":"send","input":"{}"},"effect":"external"}]}"#;

/// A reply that calls `name` and reports `usage`.
fn tool_turn(name: &str, usage: ReportedUsage) -> Vec<ModelStreamPart> {
    vec![
        ModelStreamPart::ToolCall(ToolCall {
            call_id: "c1".to_owned(),
            name: name.to_owned(),
            input: "{}".to_owned(),
        }),
        ModelStreamPart::Finish {
            finish_reason: FinishReason { unified: UnifiedFinishReason::ToolCalls, raw: None },
            usage: Some(usage),
        },
    ]
}

fn usage(input: u64, output: u64) -> Usage {
    Usage { input_tokens: input, output_tokens: output, ..Usage::default() }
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

/// The detail keys of a usage's JSON form.
fn detail_keys(usage: &Usage) -> Vec<String> {
    let json = serde_json::to_value(usage).expect("a usage has a JSON form");
    json.as_object()
        .expect("an object")
        .keys()
        .filter(|key| *key != "inputTokens" && *key != "outputTokens")
        .cloned()
        .collect()
}

/// A middleware whose `before_model` records the run's usage so far.
fn watch(seen: &Arc<Mutex<Vec<Usage>>>) -> Middleware {
    let seen = Arc::clone(seen);
    let mut watch = Middleware::default();
    watch.before_model =
        Some(Arc::new(move |ctx| -> BoxFuture<'static, Result<Decision, BoxError>> {
            seen.lock().expect("unpoisoned").push(ctx.usage);
            future::ready(Ok(Decision::Proceed)).boxed()
        }));
    watch
}

/// FR-RES1: given two usages with detail counts, two without, and a run whose two model calls
/// report cachedInputTokens 4 and none, when addUsage sums them and the run ends, then each detail
/// is summed when either side has it, absent when neither has, and RunResult.usage and
/// StepContext.usage hold cachedInputTokens 4 without being estimated
#[test]
fn detail_counts_are_summed() {
    let mut a = usage(10, 5);
    a.cached_input_tokens = Some(4);
    let mut b = usage(6, 2);
    b.reasoning_tokens = Some(1);
    let mut sum = usage(16, 7);
    (sum.cached_input_tokens, sum.reasoning_tokens) = (Some(4), Some(1));
    assert_eq!(a.add(&b), sum);
    let plain = usage(1, 2).add(&usage(3, 4));
    assert_eq!(plain, usage(4, 6));
    assert!(detail_keys(&plain).is_empty());

    let seen = Arc::new(Mutex::new(Vec::new()));
    let cached = ReportedUsage {
        input_tokens: Some(10),
        output_tokens: Some(5),
        cached_input_tokens: Some(4),
        ..ReportedUsage::default()
    };
    let model =
        Arc::new(ScriptedModel::new(vec![tool_turn("look", cached), text_turn(&["Done."], 20, 3)]));
    let mut options = settings::<()>("reader");
    let mut tool = returning("look", json!("seen"));
    tool.spec.description = "Looks.".to_owned();
    options.tools = vec![tool.arc()];
    options.middleware = vec![watch(&seen)];
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let mut run = agent.run("Look.", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    let result = block_on(run.result());

    let mut first = usage(10, 5);
    first.cached_input_tokens = Some(4);
    assert_eq!(usages(&events), [first, usage(20, 3)]);
    assert_eq!(*seen.lock().expect("unpoisoned"), [usage(0, 0), first]);
    let mut total = usage(30, 8);
    total.cached_input_tokens = Some(4);
    assert_eq!(result.usage, total);
    assert!(!result.usage.estimated);
}

/// FR-RES2: given a finish part whose detail counts are -1, 1.5 and "3", then a run state
/// serialized before the detail fields existed, when the model call is charged and the state
/// resumes, then each invalid detail is absent, the totals are charged as before, and the resumed
/// usage has no detail key
#[test]
fn invalid_details_are_dropped_and_old_states_resume() {
    // A provider is not trusted: each detail count is one a JSON number cannot hold exactly.
    let invalid = 1_u64 << 53;
    let reported = ReportedUsage {
        input_tokens: Some(10),
        output_tokens: Some(5),
        cached_input_tokens: Some(invalid),
        cache_write_input_tokens: Some(invalid),
        reasoning_tokens: Some(invalid),
    };
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn("look", reported),
        text_turn(&["Done."], 20, 3),
    ]));
    let mut options = settings::<()>("reader");
    options.tools = vec![returning("look", json!("seen")).arc()];
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let mut run = agent.run("Look.", RunOptions::default()).expect("the run starts");
    let charged = usages(&block_on(run.by_ref().collect::<Vec<_>>()));
    assert_eq!(charged, [usage(10, 5), usage(20, 3)]);
    assert!(charged.iter().flat_map(detail_keys).next().is_none());
    assert_eq!(block_on(run.result()).usage, usage(30, 8));

    let state: SerializedRunState =
        serde_json::from_str(STATE_BEFORE_DETAILS).expect("an old state reads");
    let carried = Arc::new(Mutex::new(Vec::new()));
    let mut options = settings::<()>("mailer");
    let mut send = returning("send", json!("seen"));
    (send.effect, send.needs_approval) = (Effect::External, true);
    options.tools = vec![send.arc()];
    options.middleware = vec![watch(&carried)];
    let model = Arc::new(ScriptedModel::new(vec![text_turn(&["Sent."], 20, 3)]));
    let mailer = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let request_id = state.approvals[0].request_id.clone();
    let approvals: Approvals =
        [(request_id, ApprovalAnswer::Approved { input: None, content: None })]
            .into_iter()
            .collect();
    let resumed = mailer.resume(&state, approvals, RunOptions::default()).expect("it resumes");
    let result = block_on(resumed.result());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    // The state's usage is carried into the resumed run; the result counts this execution's calls.
    let carried = carried.lock().expect("unpoisoned").clone();
    assert_eq!(carried, [usage(10, 5)]);
    assert_eq!(result.usage, usage(20, 3));
    assert!(carried.iter().chain([&result.usage]).flat_map(detail_keys).next().is_none());
}
