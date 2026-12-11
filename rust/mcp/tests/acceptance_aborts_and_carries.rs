// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! What a listed tool's call sends when it should send nothing, and what it does with a carry's
//! round, after M22's independent judgment (M22 T9, findings F1, S1 and S6). The reference's SDK
//! throws before it sends when the request's signal has already fired
//! (`@modelcontextprotocol/client` 2.4.0, `Protocol.request`), and after `close()` with "Not
//! connected"; the tool call then ends `tool_failed`. A carry's round that is not a whole number
//! lugos could have written is a carry lugos did not write.

mod support;

use futures::executor::block_on;
use lugos_core::{AbortController, ToolContext, ToolOutput};
use lugos_mcp::{McpConnection, McpOptions, connect_mcp};
use serde_json::{Map, Value, json};
use std::sync::{Arc, Mutex};
use support::{McpServer, Retry, form, input_required, text_result, tool, yes_no};

const URL: &str = "http://tools.test/mcp";

fn connect(server: &Arc<McpServer>, max_rounds: u32) -> McpConnection {
    let mut options = McpOptions::new(URL, server.clone());
    options.max_rounds = max_rounds;
    block_on(connect_mcp(options)).expect("connected")
}

fn context() -> ToolContext {
    ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned())
}

/// The output of the connection's first tool, called with `ctx`, as JSON.
fn execute(connection: &McpConnection, ctx: ToolContext) -> Value {
    match block_on(connection.tools[0].execute(json!({}), ctx)).expect("an output") {
        ToolOutput::Value(value) => value,
        ToolOutput::Error(error) => {
            json!({ "code": serde_json::to_value(error.code).expect("JSON"), "message": error.message })
        }
        other => panic!("a value or an error, not {other:?}"),
    }
}

/// FR-RPP7: given a listed tool whose run's signal has already fired, when the tool call runs,
/// then it sends no tools/call and ends tool_failed "the tool call was aborted"; and given a
/// signal that fires while the server answers the first round with input_required, when the tool
/// call goes on, then no second round is sent
#[test]
fn fr_rpp7_an_aborted_signal_sends_nothing() {
    let server = Arc::new(McpServer::new("echo", vec![tool("echo", None, json!({}))]));
    let connection = connect(&server, 10);
    let controller = AbortController::new();
    controller.abort();
    let mut ctx = context();
    ctx.signal = controller.signal();
    assert_eq!(
        execute(&connection, ctx),
        json!({ "code": "tool_failed", "message": "the tool call was aborted" })
    );
    assert_eq!(server.calls("tools/call").len(), 0);

    // The signal fires while the first round is answered: the immediate retry is not sent.
    let firing: Arc<Mutex<Option<AbortController>>> = Arc::default();
    let fired = firing.clone();
    let asking = Arc::new(McpServer::new("asker", vec![tool("ask", None, json!({}))]).answering(
        move |_: &str, _: &Map<String, Value>, _: &Retry| {
            if let Some(controller) = fired.lock().expect("unpoisoned").as_ref() {
                controller.abort();
            }
            Some(Ok(input_required(None, Some("state-1"))))
        },
    ));
    let connection = connect(&asking, 10);
    let controller = AbortController::new();
    *firing.lock().expect("unpoisoned") = Some(controller.clone());
    let mut ctx = context();
    ctx.signal = controller.signal();
    assert_eq!(
        execute(&connection, ctx),
        json!({ "code": "tool_failed", "message": "the tool call was aborted" })
    );
    assert_eq!(asking.calls("tools/call").len(), 1);
}

/// FR-RPP7: given a connection closed with close(), when one of its tools is called, then it
/// sends nothing and ends tool_failed with the SDK's text, "Not connected"
#[test]
fn fr_rpp7_a_tool_call_after_close_sends_nothing() {
    let server = Arc::new(McpServer::new("echo", vec![tool("echo", None, json!({}))]));
    let connection = connect(&server, 10);
    let before = server.requests().len();
    connection.close();
    assert_eq!(
        execute(&connection, context()),
        json!({ "code": "tool_failed", "message": "Not connected" })
    );
    assert_eq!(server.requests().len(), before);
}

/// The carry lugos writes for the question `confirm`, with `round`.
fn carry(round: Value) -> Value {
    json!({
        "pending": [{ "key": "confirm", "message": "Sure?", "requestedSchema": yes_no() }],
        "collected": {},
        "round": round,
    })
}

/// FR-RPP7: given a stored carry whose round is not a whole number from 0 to u64::MAX (1e20,
/// -1, 2.5), when the approved tool call runs again, then it ends tool_failed "the MCP call’s
/// carry is not one lugos wrote" and sends nothing; given a round of u64::MAX and a server that
/// asks again, then the reference's round-limit result, with no overflow
#[test]
fn fr_rpp7_a_round_lugos_cannot_have_written() {
    let asking = |_: &str, _: &Map<String, Value>, retry: &Retry| {
        Some(Ok(match retry.input_responses {
            None => input_required(Some(json!({ "confirm": form("Sure?", yes_no()) })), None),
            Some(_) => input_required(None, Some("again")),
        }))
    };
    let server =
        Arc::new(McpServer::new("asker", vec![tool("ask", None, json!({}))]).answering(asking));
    let connection = connect(&server, 10);
    for round in [json!(1e20), json!(-1), json!(2.5)] {
        let mut ctx = context();
        ctx.carry = Some(carry(round.clone()));
        ctx.answer = Some(json!({ "ok": true }));
        assert_eq!(
            execute(&connection, ctx),
            json!({ "code": "tool_failed", "message": "the MCP call’s carry is not one lugos wrote" }),
            "round {round}"
        );
    }
    assert_eq!(server.calls("tools/call").len(), 0);

    let mut ctx = context();
    ctx.carry = Some(carry(json!(u64::MAX)));
    ctx.answer = Some(json!({ "ok": true }));
    assert_eq!(
        execute(&connection, ctx),
        json!({ "code": "tool_failed", "message": "the MCP server asked for input more than 10 times" })
    );
    assert_eq!(server.calls("tools/call").len(), 1);

    // A round lugos wrote still runs: the retry is sent and its result returned.
    let done = Arc::new(
        McpServer::new("done", vec![tool("ask", None, json!({}))])
            .answering(|_: &str, _: &Map<String, Value>, _: &Retry| Some(Ok(text_result("done")))),
    );
    let connection = connect(&done, 10);
    let mut ctx = context();
    ctx.carry = Some(carry(json!(1)));
    ctx.answer = Some(json!({ "ok": true }));
    assert_eq!(execute(&connection, ctx), json!([{ "type": "text", "text": "done" }]));
    assert_eq!(done.calls("tools/call").len(), 1);
}
