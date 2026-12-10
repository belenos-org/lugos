// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/retry-an-idempotent-tool.test.ts
//!
//! Task: run an idempotent tool again after a transient failure, with the same idempotency key, so
//! that the service it calls deduplicates the attempts. Only a tool declared idempotent is
//! retried; the delays, their jitter and the wait itself are the application's: lugos has no
//! timer, so `sleep` waits on the application's runtime and stops when the signal fires.
//! `max_retries` is a `u32`: the reference's refused count, -1, does not compile.

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AgentOptions, Budget, Effect, ModelStreamPart, RunOptions, ToolError,
    ToolErrorCode, ToolOutput, ToolResult, ToolResultKind, define_agent,
};
use lugos_testing::fake_model;
use lugos_tools::{RetryPolicy, ToolDefinition, ToolInputSchema, define_tool, retrying};
use serde::Deserialize;
use serde_json::json;
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reservation {
    book_id: String,
}

/// FR-RES21: given an idempotent tool whose service is busy once, wrapped by retrying with a policy
/// of two retries, when the model calls it, then the second attempt reaches the model, both
/// attempts carry the same idempotency key, and a tool that is not idempotent is returned unchanged
#[test]
fn an_idempotent_tool_is_retried_with_its_key() {
    let keys = Arc::new(Mutex::new(Vec::new()));
    let record = Arc::clone(&keys);
    let schema = json!({ "type": "object", "properties": { "bookId": { "type": "string" } }, "required": ["bookId"] });
    let input = ToolInputSchema::new(schema.as_object().cloned().expect("an object"), Ok);
    let mut reserve = ToolDefinition::new(
        "reserve_book",
        "Reserve a book for a member.",
        input.clone(),
        Effect::External,
        move |reservation: Reservation, ctx: lugos_core::ToolContext| {
            let mut keys = record.lock().expect("unpoisoned");
            keys.push(ctx.idempotency_key.clone());
            let output = if keys.len() == 1 {
                ToolOutput::Error(ToolError::new(
                    ToolErrorCode::ToolFailed,
                    "The reservation service is busy.",
                ))
            } else {
                ToolOutput::Value(json!({ "bookId": reservation.book_id, "reserved": true }))
            };
            futures::future::ready(Ok(output)).boxed()
        },
    );
    // The reservation service deduplicates by key: a second attempt has no further effect.
    reserve.idempotent = true;
    let waits = Arc::new(Mutex::new(Vec::new()));
    let waited = Arc::clone(&waits);
    let policy = || {
        let waited = Arc::clone(&waited);
        RetryPolicy::new(
            2,
            // An application adds its own jitter here; lugos reads no randomness.
            |attempt| 250 * 2_u64.pow(attempt - 1),
            // An application waits on its own runtime's timer, and stops when the signal fires.
            move |ms, _signal| {
                waited.lock().expect("unpoisoned").push(ms);
                futures::future::ready(Ok(())).boxed()
            },
        )
    };
    let script: Vec<Vec<ModelStreamPart>> = serde_json::from_value(json!([
        [
            { "type": "tool-call", "callId": "call-1", "name": "reserve_book", "input": "{\"bookId\":\"b-7\"}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ],
        [
            { "type": "text-delta", "delta": "Your book is reserved." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ],
    ]))
    .expect("stream parts");
    let mut options = AgentOptions::default();
    options.name = "library".to_owned();
    options.tools = vec![retrying(define_tool(reserve).expect("a valid tool"), policy())];
    let agent =
        define_agent(Arc::new(fake_model(script)), Budget::new(3), options).expect("an agent");

    let events: Vec<AgentEvent> =
        block_on(agent.run("Reserve b-7 for me.", RunOptions::default()).expect("a run").collect());
    let results: Vec<ToolResult> = events
        .into_iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result),
            _ => None,
        })
        .collect();

    let reserved = ToolResult {
        call_id: "call-1".to_owned(),
        name: "reserve_book".to_owned(),
        kind: ToolResultKind::Value,
        output: json!({ "bookId": "b-7", "reserved": true }),
        content: None,
    };
    assert_eq!(results, [reserved]);
    let keys = keys.lock().expect("unpoisoned");
    assert_eq!(keys.len(), 2);
    assert_eq!(keys[1], keys[0]);
    assert_eq!(*waits.lock().expect("unpoisoned"), [250]);

    // A tool that is not declared idempotent is never retried: retrying returns it unchanged.
    let notify = define_tool(ToolDefinition::new(
        "notify_member",
        "Tell a member their book is ready.",
        input,
        Effect::External,
        |input: serde_json::Value, _ctx: lugos_core::ToolContext| {
            let text = format!("notified {}", input["memberId"]);
            futures::future::ready(Ok(ToolOutput::Value(json!(text)))).boxed()
        },
    ))
    .expect("a valid tool");
    assert!(Arc::ptr_eq(&retrying(Arc::clone(&notify), policy()), &notify));
}
