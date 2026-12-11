// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The replies of a `SendMessage` that the reference's SDK client refuses, each with its error name
//! and text, so that the model reads the same failures (FR-RPP14: the branches of the wire that
//! the ported tests leave out).

mod support;

use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    Handler, TckExecutor, agent_card, call_once, connect_with, handler, respond, server,
};

/// The card, then every `SendMessage` answered with `status` and `body`.
fn answering(status: u16, body: String, content_type: &'static str) -> Handler {
    let card = server(agent_card(json!({})), &TckExecutor::new());
    let reply = handler(move |_| respond(status, &body, content_type));
    Arc::new(move |request| if request.method == "GET" { card(request) } else { reply(request) })
}

/// The message of the one `tool_failed` result of a tool call answered so.
fn failure_of(status: u16, body: String, content_type: &'static str) -> Value {
    let (_, connection) = connect_with(answering(status, body, content_type), |_| {});
    let (_, results) = call_once(&connection.tool, "tck-complete-task");
    assert_eq!(results[0]["output"]["code"], "tool_failed", "{results:?}");
    results[0]["output"]["message"].clone()
}

fn json_failure(status: u16, reply: &Value) -> Value {
    failure_of(status, reply.to_string(), "application/json")
}

/// FR-RPP14: given SendMessage replies that are an HTTP error with and without a JSON-RPC error, a
/// body that is not JSON, a jsonrpc that is not 2.0, a missing payload and a JSON-RPC error of each
/// code, when a tool call reads each, then it ends tool_failed with the SDK client's error name and
/// text
#[test]
fn replies_the_sdk_refuses() {
    let said = |text: &str| json!(format!("the remote agent weather: {text}"));
    let malformed = json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32602, "message": "Invalid params" } });
    assert_eq!(json_failure(400, &malformed), said("RequestMalformedError: Invalid params"));
    let not_rpc = json!({ "error": { "code": -32602, "message": "Invalid params" } });
    let shown = format!("Error: HTTP error for SendMessage! Status: 400. Response: {not_rpc}");
    assert_eq!(json_failure(400, &not_rpc), said(&shown));
    let down = "Error: HTTP error for SendMessage! Status: 503. Response: down";
    assert_eq!(failure_of(503, "down".to_owned(), "text/plain"), said(down));
    let html = failure_of(200, "<html></html>".to_owned(), "text/html");
    assert_eq!(html, said("SyntaxError: the SendMessage reply is not JSON"));

    let version = "Error: Invalid JSON-RPC response for SendMessage: expected 'jsonrpc' to be exactly '2.0', got";
    let old = json!({ "jsonrpc": "1.0", "id": 1, "result": {} });
    assert_eq!(json_failure(200, &old), said(&format!("{version} \"1.0\".")));
    assert_eq!(
        json_failure(200, &json!({ "id": 1, "result": {} })),
        said(&format!("{version} undefined."))
    );
    let missing = json!({ "jsonrpc": "2.0", "id": 1, "result": { "task": "t" } });
    assert_eq!(json_failure(200, &missing), said("Error: Invalid response: missing payload"));
    let no_id = json!({ "jsonrpc": "2.0", "result": {} });
    let mismatch =
        "Error: JSON-RPC response ID mismatch for method SendMessage. Expected 1, got undefined.";
    assert_eq!(json_failure(200, &no_id), said(mismatch));

    let names = [
        (-32001, "TaskNotFoundError"),
        (-32002, "TaskNotCancelableError"),
        (-32003, "PushNotificationNotSupportedError"),
        (-32004, "UnsupportedOperationError"),
        (-32005, "ContentTypeNotSupportedError"),
        (-32006, "InvalidAgentResponseError"),
        (-32007, "ExtendedAgentCardNotConfiguredError"),
        (-32008, "ExtensionSupportRequiredError"),
        (-32009, "VersionNotSupportedError"),
        (-32600, "RequestMalformedError"),
        (-32601, "RequestMalformedError"),
        (-32700, "RequestMalformedError"),
        (-32000, "JsonRpcTransportError"),
    ];
    for (code, name) in names {
        let reply =
            json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": code, "message": "No." } });
        assert_eq!(json_failure(200, &reply), said(&format!("{name}: No.")), "{code}");
    }
    let odd =
        json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32001, "message": { "why": 1 } } });
    assert_eq!(json_failure(200, &odd), said("TaskNotFoundError: [object Object]"));
    let silent = json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32001 } });
    assert_eq!(
        json_failure(200, &silent),
        said("TaskNotFoundError: An unexpected error occurred.")
    );
}

/// FR-RPP12: given JSON-RPC errors whose message is absent, null, empty, an array or a large
/// number, error bodies whose jsonrpc is "", 0 or 1, and ids that are null or an array, when a
/// tool call reads each, then its text is the reference's, read from the reference run on each
/// reply (M22 T9, judgment N1), but for the HTTP status text, which HttpResponse does not carry
#[test]
fn the_sdk_texts_of_odd_replies() {
    let said = |text: &str| json!(format!("the remote agent weather: {text}"));
    let error = |message: Option<Value>| {
        let mut error = json!({ "code": -32001 });
        if let Some(message) = message {
            error["message"] = message;
        }
        json!({ "jsonrpc": "2.0", "id": 1, "error": error })
    };
    let unexpected = said("TaskNotFoundError: An unexpected error occurred.");
    assert_eq!(json_failure(200, &error(None)), unexpected);
    assert_eq!(json_failure(200, &error(Some(Value::Null))), unexpected);
    assert_eq!(json_failure(200, &error(Some(json!("")))), said("TaskNotFoundError: "));
    let list = error(Some(json!([1, null, "a", [2, 3]])));
    assert_eq!(json_failure(200, &list), said("TaskNotFoundError: 1,,a,2,3"));
    let large = json!({ "jsonrpc": "2.0", "id": 1, "error": { "code": -32000, "message": 1e21 } });
    assert_eq!(json_failure(200, &large), said("JsonRpcTransportError: 1e+21"));
    for jsonrpc in [json!(""), json!(0)] {
        let body = json!({ "jsonrpc": jsonrpc, "error": { "code": -32001, "message": "No." } });
        let shown = format!("Error: HTTP error for SendMessage! Status: 500. Response: {body}");
        assert_eq!(json_failure(500, &body), said(&shown), "{jsonrpc}");
    }
    let one = json!({ "jsonrpc": 1, "error": { "code": -32001, "message": "No." } });
    assert_eq!(json_failure(500, &one), said("TaskNotFoundError: No."));
    let mismatch = "Error: JSON-RPC response ID mismatch for method SendMessage. Expected 1, got";
    let null = json!({ "jsonrpc": "2.0", "id": null, "result": {} });
    assert_eq!(json_failure(200, &null), said(&format!("{mismatch} null.")));
    let array = json!({ "jsonrpc": "2.0", "id": [1, null], "result": {} });
    assert_eq!(json_failure(200, &array), said(&format!("{mismatch} 1,.")));
}
