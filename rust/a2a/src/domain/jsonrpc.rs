// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The JSON-RPC 2.0 envelope of a blocking `SendMessage`, written on the wire (ADR 0027, section
//! 4), as `python/a2a` writes it.
//!
//! The reference sends it through the official SDK's client (`@a2a-js/sdk` 1.3.0); this module
//! writes the same request and reads the reply as that client does, with its error names and
//! texts, so that the model reads the same failures. Two texts differ, as in Python: an HTTP
//! error omits the status text, which `HttpResponse` does not carry, and a redirect is refused
//! with lugos's own text (D-50).

use lugos_core::json_text;
use serde_json::{Value, json};

/// The protocol version every request carries in `A2A-Version`.
pub(crate) const A2A_VERSION: &str = "1.0";
const SEND_MESSAGE: &str = "SendMessage";

/// What a `SendMessage` reply holds.
pub(crate) enum Reply {
    /// A task.
    Task(Value),
    /// A direct message.
    Message(Value),
}

/// The refusal of a redirect, which lugos never follows (D-50).
pub(crate) fn redirect(method: &str, url: &str, status: u16) -> String {
    format!(
        "Error: {method} {url} was answered with a redirect ({status}), which lugos does not follow"
    )
}

/// The body of a blocking `SendMessage` request.
pub(crate) fn send_message(id: u64, message: Value, tenant: Option<&str>) -> Vec<u8> {
    let mut params = json!({ "message": message, "configuration": {} });
    if let Some(tenant) = tenant {
        params["tenant"] = json!(tenant);
    }
    let envelope = json!({ "jsonrpc": "2.0", "method": SEND_MESSAGE, "params": params, "id": id });
    envelope.to_string().into_bytes()
}

/// A value as the SDK's texts show it, as ECMAScript's `String` does: a string as it is, an
/// array's items joined by commas (a `null` item empty), an object `[object Object]`.
fn shown(value: Option<&Value>) -> String {
    let item = |value: &Value| if value.is_null() { String::new() } else { shown(Some(value)) };
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items.iter().map(item).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".to_owned(),
        Some(value) => json_text(value),
        None => "undefined".to_owned(),
    }
}

/// Whether ECMAScript reads `value` as true.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(number) => number.as_f64().is_some_and(|number| number != 0.0),
        Value::String(text) => !text.is_empty(),
        _ => true,
    }
}

/// The SDK's error for a JSON-RPC error object: `<name>: <message>`.
fn rpc_error(error: &Value) -> String {
    let name = match error.get("code").and_then(Value::as_f64) {
        Some(-32001.0) => "TaskNotFoundError",
        Some(-32002.0) => "TaskNotCancelableError",
        Some(-32003.0) => "PushNotificationNotSupportedError",
        Some(-32004.0) => "UnsupportedOperationError",
        Some(-32005.0) => "ContentTypeNotSupportedError",
        Some(-32006.0) => "InvalidAgentResponseError",
        Some(-32007.0) => "ExtendedAgentCardNotConfiguredError",
        Some(-32008.0) => "ExtensionSupportRequiredError",
        Some(-32009.0) => "VersionNotSupportedError",
        Some(-32600.0 | -32601.0 | -32602.0 | -32700.0) => "RequestMalformedError",
        _ => "JsonRpcTransportError",
    };
    // The SDK's error class falls back to its own text when the message is absent or `null`.
    let message = error.get("message").filter(|message| !message.is_null());
    let message = message.map_or("An unexpected error occurred.".to_owned(), |m| shown(Some(m)));
    format!("{name}: {message}")
}

/// The task or the message a `SendMessage` reply holds, or the SDK's error text.
pub(crate) fn read_reply(status: u16, text: &str, id: u64) -> Result<Reply, String> {
    let body: Option<Value> = serde_json::from_str(text).ok();
    if !(200..300).contains(&status) {
        let error = body.as_ref().filter(|body| body.get("jsonrpc").is_some_and(truthy));
        // The SDK's `errorJson.jsonrpc && errorJson.error`: any truthy error, an object or not.
        if let Some(error) = error.and_then(|body| body.get("error")).filter(|e| truthy(e)) {
            return Err(rpc_error(error));
        }
        let failure = format!("HTTP error for {SEND_MESSAGE}! Status: {status}. Response: {text}");
        return Err(format!("Error: {failure}"));
    }
    let Some(body) = body else {
        return Err(format!("SyntaxError: the {SEND_MESSAGE} reply is not JSON"));
    };
    if body.get("jsonrpc") != Some(&json!("2.0")) || !body.is_object() {
        return Err(format!(
            "Error: Invalid JSON-RPC response for {SEND_MESSAGE}: expected 'jsonrpc' to be exactly '2.0', got {}.",
            body.get("jsonrpc").map_or("undefined".to_owned(), json_text)
        ));
    }
    if let Some(error) = body.get("error") {
        return Err(rpc_error(error));
    }
    // The SDK's `!==`: a JSON number equal to the id, and nothing else (`true` is not 1).
    let got = body.get("id");
    if got.and_then(Value::as_f64) != Some(id as f64) {
        return Err(format!(
            "Error: JSON-RPC response ID mismatch for method {SEND_MESSAGE}. Expected {id}, got {}.",
            shown(got)
        ));
    }
    let result = body.get("result");
    match (result.and_then(|r| r.get("task")), result.and_then(|r| r.get("message"))) {
        (Some(task), _) if task.is_object() => Ok(Reply::Task(task.clone())),
        (_, Some(message)) if message.is_object() => Ok(Reply::Message(message.clone())),
        _ => Err("Error: Invalid response: missing payload".to_owned()),
    }
}
