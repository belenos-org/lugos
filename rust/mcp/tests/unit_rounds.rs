// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/unit/rounds.test.ts
//!
//! The rounds of an input-required tool call (ADR 0010, section 4): a carry lugos did not write,
//! or an approved answer without content, ends the call as a value. The reference tests its
//! private `startOf`; Rust reaches the same rule through a listed tool's `execute`, with the
//! context's `carry` and `answer` set as a resumed tool call sets them, and nothing is sent.

mod support;

use futures::executor::block_on;
use lugos_core::{Tool, ToolContext, ToolOutput};
use lugos_mcp::{McpOptions, connect_mcp};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{McpServer, tool};

fn form() -> Value {
    json!({ "type": "object", "properties": { "ok": { "type": "boolean" } }, "required": ["ok"] })
}

fn question() -> Value {
    json!({ "key": "confirm", "message": "Sure?", "requestedSchema": form() })
}

fn carry() -> Value {
    json!({ "pending": [question()], "collected": {}, "round": 1 })
}

/// `carry()` with `key` set to `value`.
fn with(key: &str, value: Value) -> Value {
    let mut carry = carry();
    carry[key] = value;
    carry
}

/// The output of the listed tool run again with `carry` and `answer`, and the server's tool calls.
fn outcome_of(carry: Value, answer: Option<Value>) -> (Option<String>, usize) {
    let server = Arc::new(McpServer::new("rounds", vec![tool("ask", None, json!({}))]));
    let connection =
        block_on(connect_mcp(McpOptions::<()>::new("http://rounds.test/mcp", server.clone())))
            .expect("connected");
    let tool: &Arc<dyn Tool> = &connection.tools[0];
    let mut ctx = ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned());
    ctx.carry = Some(carry);
    ctx.answer = answer;
    let output = block_on(tool.execute(json!({}), ctx)).expect("an output");
    let code = match output {
        ToolOutput::Error(error) => {
            serde_json::to_value(error.code).expect("JSON").as_str().map(str::to_owned)
        }
        _ => None,
    };
    (code, server.calls("tools/call").len())
}

/// ends with tool_failed for a carry lugos did not write
#[test]
fn ends_with_tool_failed_for_a_foreign_carry() {
    let broken = [
        json!("text"),
        with("round", json!("one")),
        with("collected", json!([])),
        with("pending", json!([])),
        with("pending", json!("confirm")),
        with("pending", json!([question(), { "key": "other" }])),
        with(
            "pending",
            json!([{ "key": "confirm", "message": "Sure?", "requestedSchema": "form" }]),
        ),
        with("pending", json!([{ "key": 1, "message": "Sure?", "requestedSchema": form() }])),
        with("requestState", json!(7)),
    ];
    for value in broken {
        assert_eq!(
            outcome_of(value.clone(), Some(json!({ "ok": true }))),
            (Some("tool_failed".to_owned()), 0),
            "{value}"
        );
    }
    // The carry lugos writes, answered: the retry is sent.
    assert_eq!(outcome_of(carry(), Some(json!({ "ok": true }))), (None, 1));
}

/// ends with input_invalid when an approved answer has no content
#[test]
fn ends_with_input_invalid_without_content() {
    assert_eq!(outcome_of(carry(), None), (Some("input_invalid".to_owned()), 0));
}
