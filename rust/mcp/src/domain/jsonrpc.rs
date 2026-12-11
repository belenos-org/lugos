// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! MCP 2026-07-28 on the wire, the pure part (ADR 0024, section 4): the JSON-RPC 2.0 envelopes,
//! the protocol data each request carries in `_meta`, the HTTP headers, and the reading of an
//! answer.

use super::tools::Declaration;
use lugos_core::json_text;
use serde_json::{Map, Value, json};

/// The only protocol version spoken, without fallback (ADR 0010, section 1).
pub(crate) const VERSION: &str = "2026-07-28";

/// The error code of a server that does not speak the version asked.
pub(crate) const UNSUPPORTED_VERSION: i64 = -32022;

/// An error answer of the server, or an answer lugos cannot read.
#[derive(Debug)]
pub(crate) struct RpcError {
    pub(crate) message: String,
    pub(crate) code: Option<i64>,
    pub(crate) data: Value,
}

impl RpcError {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: None, data: Value::Null }
    }
}

/// A JSON-RPC request whose `_meta` holds what every request carries beside `params`' own keys:
/// lugos declares form elicitation only.
pub(crate) fn request_body(id: Value, method: &str, mut params: Map<String, Value>) -> Value {
    let mut meta =
        params.remove("_meta").and_then(|meta| meta.as_object().cloned()).unwrap_or_default();
    meta.insert(
        "io.modelcontextprotocol/clientCapabilities".to_owned(),
        json!({ "elicitation": { "form": {} } }),
    );
    meta.insert(
        "io.modelcontextprotocol/clientInfo".to_owned(),
        json!({ "name": "lugos", "version": "0" }),
    );
    meta.insert("io.modelcontextprotocol/protocolVersion".to_owned(), json!(VERSION));
    params.insert("_meta".to_owned(), Value::Object(meta));
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
}

/// The headers of a request: media types, version, `Mcp-Method` and `Mcp-Name`.
pub(crate) fn request_headers(method: &str, name: Option<&str>) -> Vec<(String, String)> {
    let mut headers = vec![
        ("accept", "application/json, text/event-stream"),
        ("content-type", "application/json"),
        ("mcp-method", method),
        ("mcp-protocol-version", VERSION),
    ];
    headers.extend(name.map(|name| ("mcp-name", name)));
    headers.into_iter().map(|(key, value)| (key.to_owned(), value.to_owned())).collect()
}

/// An argument as a header's text, as the official SDK writes it, or `None`.
fn text_of(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Number(number) => {
            const SAFE: u64 = 9_007_199_254_740_991;
            match (number.as_i64(), number.as_u64(), number.as_f64()) {
                (Some(n), _, _) => (n.unsigned_abs() <= SAFE).then(|| n.to_string()),
                (None, Some(_), _) => None,
                (_, _, Some(n)) if n.fract() != 0.0 || n.abs() <= 9_007_199_254_740_991.0 => {
                    Some(json_text(value))
                }
                _ => None,
            }
        }
        _ => None,
    }
}

/// A header value as is when plain ASCII without edge spaces, else as Base64.
fn encoded(text: &str) -> String {
    let plain = !text.is_empty()
        && (!text.starts_with("=?base64?") || !text.ends_with("?="))
        && text == text.trim()
        && text.chars().all(|c| c == '\t' || (' '..='~').contains(&c));
    if plain { text.to_owned() } else { format!("=?base64?{}?=", base64(text.as_bytes())) }
}

/// Padded base64 of RFC 4648 §4.
fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let word = chunk
            .iter()
            .enumerate()
            .fold(0u32, |word, (i, b)| word | (u32::from(*b) << (16 - 8 * i)));
        for index in 0..4 {
            let sextet = (word >> (18 - 6 * index)) & 63;
            out.push(if index <= chunk.len() {
                char::from(ALPHABET[sextet as usize])
            } else {
                '='
            });
        }
    }
    out
}

/// The `Mcp-Param-*` headers of a `tools/call`: each declared argument not null.
pub(crate) fn param_headers(
    declarations: &[Declaration],
    arguments: &Value,
) -> Vec<(String, String)> {
    let mut headers = Vec::new();
    for (path, name) in declarations {
        let value = path.iter().try_fold(arguments, |value, key| value.get(key));
        if let Some(text) = value.and_then(text_of) {
            headers.push((format!("mcp-param-{}", name.to_lowercase()), encoded(&text)));
        }
    }
    headers
}

/// The result of a JSON-RPC answer, with its `resultType`; else the error.
pub(crate) fn result_of(
    message: Map<String, Value>,
    method: &str,
) -> Result<Map<String, Value>, RpcError> {
    if let Some(Value::Object(error)) = message.get("error") {
        let text = match error.get("message") {
            Some(Value::String(text)) => text.clone(),
            Some(other) => json_text(other),
            None => "undefined".to_owned(),
        };
        let data = error.get("data").cloned().unwrap_or_default();
        return Err(RpcError {
            message: text,
            code: error.get("code").and_then(Value::as_i64),
            data,
        });
    }
    let Some(Value::Object(result)) = message.get("result") else {
        return Err(RpcError::new(format!("Invalid result for {method}: not an object")));
    };
    match result.get("resultType") {
        Some(Value::String(_)) => Ok(result.clone()),
        None => Err(RpcError::new(format!(
            "Invalid result for {method}: missing required resultType — servers implementing protocol revision 2026-07-28 MUST include it (the absent-means-complete bridge applies only to earlier-revision servers)"
        ))),
        Some(_) => {
            Err(RpcError::new(format!("Invalid result for {method}: non-string resultType")))
        }
    }
}
