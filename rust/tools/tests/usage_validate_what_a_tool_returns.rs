// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/validate-what-a-tool-returns.test.ts
//!
//! Task: validate what a tool returns, so the model never receives a value you did not mean to
//! send. An output check is asynchronous and gives the value the model receives, or its issues.
//! A Rust tool that "returns nothing" returns `null`; the reference's schema-library transform is
//! written by hand.

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, Effect, ModelRequest, ModelStreamPart, RunOptions, RunResult,
    StopReason, Tool, ToolOutput, ToolResult, ToolResultKind, define_agent,
};
use lugos_testing::fake_model;
use lugos_tools::{ToolDefinition, ToolInputSchema, ToolValidator, define_tool};
use serde_json::{Value, json};
use std::sync::Arc;

/// Runs `tool` once through an agent: what the model received, its requests and the result.
fn call_once(tool: Arc<dyn Tool>) -> (Vec<ToolResult>, Vec<ModelRequest>, RunResult) {
    let name = tool.spec().name;
    let script: Vec<Vec<ModelStreamPart>> = serde_json::from_value(json!([
        [
            { "type": "tool-call", "callId": "call-1", "name": name, "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ],
        [
            { "type": "text-delta", "delta": "Done." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ],
    ]))
    .expect("stream parts");
    let model = Arc::new(fake_model(script));
    let mut options = AgentOptions::default();
    options.name = "shelf".to_owned();
    options.tools = vec![tool];
    let agent = define_agent(model.clone(), Budget::new(3), options).expect("an agent");
    let events: Vec<AgentEvent> =
        block_on(agent.run("Go.", RunOptions::default()).expect("a run").collect());
    let results = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect();
    (results, model.requests(), RunResult::from_events(&events))
}

/// A tool that returns `returned`, checked by `output`.
fn returning(name: &str, returned: Value, output: ToolValidator) -> Arc<dyn Tool> {
    let input = ToolInputSchema::new(
        json!({ "type": "object" }).as_object().cloned().expect("an object"),
        Ok,
    );
    let mut definition =
        ToolDefinition::new(name, "A shelf lookup.", input, Effect::Read, move |_: Value, _ctx| {
            futures::future::ready(Ok(ToolOutput::Value(returned.clone()))).boxed()
        });
    definition.output = Some(output);
    define_tool(definition).expect("a valid tool")
}

/// A synchronous check, as an output validator.
fn check(f: fn(Value) -> Result<Value, Vec<String>>) -> ToolValidator {
    Arc::new(move |value| futures::future::ready(Ok(f(value))).boxed())
}

/// FR-TL2: given a tool with an output schema that returns a value the schema refuses, when it
/// runs, then the model receives an output_invalid error result that does not contain the value,
/// and the run continues
#[test]
fn a_refused_value_never_reaches_the_model() {
    let integer = check(|value| match value.as_i64() {
        Some(_) => Ok(value),
        None => Err(vec!["expected an integer".to_owned()]),
    });
    // A bug that would leak a secret.
    let count = returning("count_copies", json!("internal: shelf B, vault code 0000"), integer);

    let (results, requests, result) = call_once(count);

    assert_eq!(
        (results[0].kind, &results[0].output["code"]),
        (ToolResultKind::Error, &json!("output_invalid"))
    );
    assert!(!json!(requests[1].messages).to_string().contains("vault code"));
    assert_eq!((result.stop_reason, result.output), (Some(StopReason::End), Some(json!("Done."))));
}

/// given a tool with an output schema whose execute returns nothing, when it runs, then the model
/// receives output_invalid, not an empty value
#[test]
fn nothing_is_output_invalid() {
    let shelf = check(|value| match value.get("shelf") {
        Some(Value::String(_)) => Ok(value),
        _ => Err(vec!["shelf must be a string".to_owned()]),
    });
    let (results, _, _) = call_once(returning("shelf_of", Value::Null, shelf)); // a bug: no return

    assert_eq!(
        (results[0].kind, &results[0].output["code"]),
        (ToolResultKind::Error, &json!("output_invalid"))
    );
}

/// given output schemas that transform the value, a zod schema that trims and defaults or a
/// hand-written validator whose validate is asynchronous, when the tool returns, then the model
/// receives the validated value, not the raw one, or output_invalid when the validator refuses
#[test]
fn the_model_receives_the_checked_value() {
    // Trims the shelf and fills the default floor.
    let trimming = check(|value| match value.get("shelf") {
        Some(Value::String(shelf)) => Ok(
            json!({ "shelf": shelf.trim(), "floor": value.get("floor").cloned().unwrap_or(json!(0)) }),
        ),
        _ => Err(vec!["shelf must be a string".to_owned()]),
    });
    let (trimmed, _, _) = call_once(returning("shelf_of", json!({ "shelf": "  B12  " }), trimming));
    assert_eq!(
        (trimmed[0].kind, &trimmed[0].output),
        (ToolResultKind::Value, &json!({ "shelf": "B12", "floor": 0 }))
    );

    // A check that answers asynchronously, as one that consults a service would: it is pending
    // at its first poll and wakes itself, so it settles only when awaited.
    let known_shelf: ToolValidator = Arc::new(|value| {
        async move {
            let mut answered = false;
            futures::future::poll_fn(move |cx| {
                if answered {
                    return std::task::Poll::Ready(());
                }
                answered = true;
                cx.waker().wake_by_ref();
                std::task::Poll::Pending
            })
            .await;
            let shelf = value.as_str().map(str::trim).unwrap_or_default().to_owned();
            let known = shelf.len() > 1
                && shelf.starts_with(|c: char| c.is_ascii_uppercase())
                && shelf[1..].chars().all(|c| c.is_ascii_digit());
            Ok(if known { Ok(json!(shelf)) } else { Err(vec!["not a known shelf".to_owned()]) })
        }
        .boxed()
    });
    let (known, _, _) = call_once(returning("shelf_of", json!(" B12 "), Arc::clone(&known_shelf)));
    let (unknown, _, _) = call_once(returning("shelf_of", json!("the basement"), known_shelf));

    assert_eq!((known[0].kind, &known[0].output), (ToolResultKind::Value, &json!("B12")));
    assert_eq!(
        (unknown[0].kind, &unknown[0].output["code"]),
        (ToolResultKind::Error, &json!("output_invalid"))
    );
}
