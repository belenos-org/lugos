// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The core's value helpers and the ports' provided behaviour: the filter predicate, coded tool
//! errors and questions, a tool's absent options, the hooks a middleware implements, and the
//! restore of an interrupted state with an end value.

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::machine::{Setup, restore_run_state, serialize_run_state};
use lugos_core::{
    BoxError, Budget, Decision, Effect, Elicitation, HookName, Middleware, SerializedRunState,
    Tool, ToolContext, ToolElicitation, ToolError, ToolErrorCode, ToolOutput, ToolSpec,
    matches_filter,
};
use serde_json::{Map, Value, json};
use std::sync::Arc;

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// Given metadata and filters, when matches_filter runs, then every clause must hold with a
/// strictly equal value of an own key; a missing key never matches, not even null, and an empty
/// filter or clause always holds
#[test]
fn the_filter_predicate() {
    let metadata = object(json!({ "tenant": "a", "n": 1, "ok": true, "none": null, "list": [1] }));
    let holds = |filter: Value| {
        let clauses: Vec<Map<String, Value>> = filter
            .as_array()
            .into_iter()
            .flatten()
            .cloned()
            .map(object)
            .collect();
        matches_filter(&metadata, &clauses)
    };
    assert!(holds(json!([])));
    assert!(holds(json!([{}])));
    assert!(holds(json!([{ "tenant": "a", "n": 1.0 }, { "ok": true }])));
    assert!(holds(json!([{ "none": null }])));
    assert!(!holds(json!([{ "missing": null }])));
    assert!(!holds(json!([{ "tenant": "a" }, { "tenant": "b" }])));
    assert!(!holds(json!([{ "n": "1" }])));
    assert!(!holds(json!([{ "list": [1] }])));
}

/// Given a coded error and a question, when they are built, then they hold their code, message,
/// question and carry, and each is a tool output
#[test]
fn coded_errors_and_questions() {
    let error = ToolError::new(ToolErrorCode::ToolTimeout, "slow");
    assert_eq!(
        (error.code, error.message.as_str()),
        (ToolErrorCode::ToolTimeout, "slow")
    );
    let question = Elicitation {
        message: "Which?".to_owned(),
        requested_schema: Map::new(),
    };
    let asked = ToolElicitation::new(question.clone());
    assert_eq!(asked.carry, None);
    let carried = asked.with_carry(Value::Null);
    assert_eq!(carried.carry, Some(Value::Null));
    assert_eq!(ToolOutput::from(error.clone()), ToolOutput::Error(error));
    assert_eq!(
        ToolOutput::from(carried.clone()),
        ToolOutput::Elicitation(carried)
    );
    assert_eq!(ToolOutput::from(json!(1)), ToolOutput::Value(json!(1)));
}

struct Look;

impl Tool for Look {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "look".to_owned(),
            description: "Looks.".to_owned(),
            input_schema: Map::new(),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let key = ctx.idempotency_key;
        async move { Ok(ToolOutput::Value(json!({ "input": input, "key": key }))) }.boxed()
    }
}

/// Given a tool that implements only its spec, effect and execute, when the runtime asks its
/// other options, then it is not idempotent, keeps its input, needs no approval and asks nothing
#[test]
fn a_tool_s_absent_options() {
    let tool = Look;
    let ctx = ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned());
    assert!(!tool.idempotent());
    assert_eq!(tool.validate(json!({ "q": 1 })), Ok(json!({ "q": 1 })));
    assert!(matches!(
        block_on(tool.needs_approval(&json!({}), &ctx)),
        Ok(false)
    ));
    assert_eq!(tool.elicitation(&json!({})), None);
    let output = block_on(tool.execute(json!(2), ctx)).ok();
    assert_eq!(
        output,
        Some(ToolOutput::Value(json!({ "input": 2, "key": "r:1:0" })))
    );
}

/// Given middleware with some hooks set, when its hooks are listed, then they are the decision
/// hooks it implements, in the order a run reaches them, and a clone lists the same
#[test]
fn the_hooks_a_middleware_implements() {
    let mut middleware: Middleware = Middleware::default();
    assert_eq!(middleware.hooks(), []);
    middleware.after_tool = Some(Arc::new(|_, _, _| async { Ok(Decision::Proceed) }.boxed()));
    middleware.before_model = Some(Arc::new(|_| async { Ok(Decision::Proceed) }.boxed()));
    middleware.prepare_model = Some(Arc::new(|_, request| async { Ok(request) }.boxed()));
    assert_eq!(
        middleware.hooks(),
        [HookName::BeforeModel, HookName::AfterTool]
    );
    let mut all = middleware.clone();
    all.after_model = Some(Arc::new(|_, _| async { Ok(Decision::Proceed) }.boxed()));
    all.before_tool = Some(Arc::new(|_, _| async { Ok(Decision::Proceed) }.boxed()));
    assert_eq!(all.hooks().len(), 4);
    assert!(middleware.prepare_model.is_some());
}

/// Given an interrupted state whose batch holds end tool calls, when it is restored, then the
/// end value keeps the index of the last call that settled with it, the results before the first
/// open call count as emitted, and serializing the restored state gives the same state
#[test]
fn restoring_an_end_value() {
    let saved: SerializedRunState = serde_json::from_value(json!({
        "version": 1,
        "runId": "r",
        "agent": "a",
        "messages": [
            { "role": "user", "content": [{ "type": "text", "text": "Hi" }] },
            { "role": "assistant", "content": [
                { "type": "tool-call", "callId": "c1", "name": "answer", "input": "{}" },
                { "type": "tool-call", "callId": "c2", "name": "answer", "input": "{}" },
                { "type": "tool-call", "callId": "c3", "name": "look", "input": "{}" },
            ] },
        ],
        "step": 1,
        "usage": { "inputTokens": 10, "outputTokens": 5 },
        "pendingToolCalls": [{ "callId": "c3", "name": "look", "input": "{}" }],
        "toolResults": [
            { "callId": "c1", "name": "answer", "kind": "value", "output": 1 },
            { "callId": "c2", "name": "answer", "kind": "value", "output": 2 },
        ],
        "approvals": [{
            "requestId": "q1",
            "reason": "look needs approval",
            "call": { "callId": "c3", "name": "look", "input": "{}" },
            "effect": "write",
        }],
        "endOutput": { "value": 2 },
    }))
    .expect("a serialized state");
    let mut setup = Setup::new(Budget::new(2));
    setup.end_on = Some("answer".to_owned());
    let state = restore_run_state("a", &saved, setup.clone());
    let end = state.end_output.as_ref().expect("an end value");
    assert_eq!((&end.value, end.index), (&json!(2), Some(1)));
    assert_eq!(state.emitted, 2);
    assert_eq!(serialize_run_state(&state, None), saved);

    let mut unmatched = saved.clone();
    unmatched.end_output = Some(serde_json::from_value(json!({ "value": 3 })).expect("an end"));
    let state = restore_run_state("a", &unmatched, setup);
    assert_eq!(state.end_output.and_then(|end| end.index), None);
}
