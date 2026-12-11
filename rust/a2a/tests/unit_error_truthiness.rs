// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The SDK's text of a non-2xx reply whose `error` is not an object (`lugos-cqb`). The reference's
//! SDK client (`@a2a-js/sdk` 1.3.0, `JsonRpcTransport._sendRpcRequest`) reads a non-2xx body as a
//! JSON-RPC error when `errorJson.jsonrpc && errorJson.error` holds, by ECMAScript truthiness:
//! `true`, `1`, `"x"` and any array pass, and the error's absent `code` and `message` give
//! `JsonRpcTransportError: An unexpected error occurred.`; `0`, `-0.0`, `""`, `false` and `null`
//! do not, and give the HTTP error text. Each text was read from the reference run on the reply.

mod support;

use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    Handler, TckExecutor, agent_card, call_once, connect_with, handler, respond, server,
};

/// The card, then every `SendMessage` answered with `status` and `body`.
fn answering(status: u16, body: String) -> Handler {
    let card = server(agent_card(json!({})), &TckExecutor::new());
    let reply = handler(move |_| respond(status, &body, "application/json"));
    Arc::new(move |request| if request.method == "GET" { card(request) } else { reply(request) })
}

/// The message of the one `tool_failed` result of a tool call answered with `status` and `body`.
fn failure_of(status: u16, body: &Value) -> Value {
    let (_, connection) = connect_with(answering(status, body.to_string()), |_| {});
    let (_, results) = call_once(&connection.tool, "tck-complete-task");
    assert_eq!(results[0]["output"]["code"], "tool_failed", "{results:?}");
    results[0]["output"]["message"].clone()
}

/// Given non-2xx bodies whose jsonrpc is "2.0" and whose error is true, 1, "x", [] or [1, 2], when
/// a tool call reads each, then its text is the SDK's JsonRpcTransportError with its own text; with
/// an error of 0, -0.0, "", false or null, it is the HTTP error text
#[test]
fn truthy_errors_that_are_not_objects() {
    let said = |text: &str| json!(format!("the remote agent weather: {text}"));
    let unexpected = said("JsonRpcTransportError: An unexpected error occurred.");
    for error in [json!(true), json!(1), json!("x"), json!([]), json!([1, 2])] {
        let body = json!({ "jsonrpc": "2.0", "error": error });
        assert_eq!(failure_of(500, &body), unexpected, "{error}");
    }
    for error in [json!(0), json!(-0.0), json!(""), json!(false), Value::Null] {
        let body = json!({ "jsonrpc": "2.0", "error": error });
        let shown = format!("Error: HTTP error for SendMessage! Status: 500. Response: {body}");
        assert_eq!(failure_of(500, &body), said(&shown), "{error}");
    }
}
