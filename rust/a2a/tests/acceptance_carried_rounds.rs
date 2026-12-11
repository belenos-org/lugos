// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A stored carry's round after M22's independent judgment (M22 T9, finding S1): a round that does
//! not fit `u64` is a carry lugos did not write, refused as the reference refuses a round that is
//! not a positive whole number, before anything is sent; the largest round that fits still
//! reaches the round limit without an overflow.

mod support;

use futures::executor::block_on;
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{ToolContext, ToolOutput};
use serde_json::{Value, json};
use support::{AGENT_URL, TestTransport, agent_card, wire_fixture};

/// A reply that asks for input again on the task the carry names.
fn input_required() -> Value {
    json!({ "jsonrpc": "2.0", "id": 1, "result": { "task": {
        "id": "task-1", "contextId": "ctx-1", "kind": "task",
        "status": { "state": "TASK_STATE_INPUT_REQUIRED" },
    } } })
}

/// The output of a tool call that runs again with `round` in its carry and a reply, as JSON.
fn resumed(wire: &std::sync::Arc<TestTransport>, round: Value) -> Value {
    let mut options = A2aOptions::new(AGENT_URL, wire.clone());
    options.name = Some("weather".to_owned());
    let connection = block_on(connect_a2a(options)).expect("connected");
    let mut ctx = ToolContext::new(std::sync::Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned());
    ctx.carry = Some(json!({ "taskId": "task-1", "contextId": "ctx-1", "round": round }));
    ctx.answer = Some(json!({ "reply": "Paris" }));
    match block_on(connection.tool.execute(json!({ "message": "Weather?" }), ctx)) {
        Ok(ToolOutput::Error(error)) => {
            json!({ "code": serde_json::to_value(error.code).expect("JSON"), "message": error.message })
        }
        other => panic!("a failed tool result, not {other:?}"),
    }
}

/// FR-RPP11: given a stored carry whose round does not fit u64 (1e20), when the approved tool
/// call runs again, then it ends tool_failed "the A2A call’s carry is not one lugos wrote" with no
/// request sent; given a round of u64::MAX and a reply asking again, then the reference's
/// round-limit result, with no overflow
#[test]
fn fr_rpp11_a_round_that_does_not_fit() {
    let wire = TestTransport::new(wire_fixture(AGENT_URL, agent_card(json!({})), vec![]));
    assert_eq!(
        resumed(&wire, json!(1e20)),
        json!({ "code": "tool_failed", "message": "the A2A call’s carry is not one lugos wrote" })
    );
    assert_eq!(wire.posts().len(), 0);

    let wire =
        TestTransport::new(wire_fixture(AGENT_URL, agent_card(json!({})), vec![input_required()]));
    assert_eq!(
        resumed(&wire, json!(u64::MAX)),
        json!({ "code": "tool_failed", "message": "the remote agent weather asked for input more than 10 times" })
    );
    assert_eq!(wire.messages().len(), 1);
}
