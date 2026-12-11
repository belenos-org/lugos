// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! MCP 2026-07-28 on the wire: one JSON-RPC request per HTTP POST, through the caller's transport.
//! The answer comes as a JSON body or as an SSE stream, read here until the answer to the request
//! arrives (a private reader: the core's SSE parser belongs to `lugos-provider-http`). No redirect
//! is followed (D-51): a 3xx answer is a failure, as any other answer lugos cannot read.

use crate::domain::jsonrpc::{RpcError, request_body, request_headers, result_of};
use crate::runtime::connect::HeadersFn;
use futures::StreamExt;
use lugos_core::{HttpBody, HttpRequest, HttpTransport, json_text};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

type Object = Map<String, Value>;

/// One connection's requests: its id tag and counters, the URL and the caller's headers.
pub(crate) struct Wire {
    pub(crate) url: String,
    pub(crate) transport: Arc<dyn HttpTransport>,
    pub(crate) headers: Option<HeadersFn>,
    /// The connection's tag: each request id is sent as the tag and the id's JSON text, so that a
    /// retry after a restart never repeats the first request's id (ADR 0010, 2026-12-02).
    pub(crate) tag: String,
    pub(crate) closed: AtomicBool,
    pub(crate) probes: AtomicU64,
    pub(crate) next: AtomicU64,
}

impl Wire {
    /// The id of the next `server/discover` probe.
    pub(crate) fn probe_id(&self) -> Value {
        Value::from(format!(
            "server-discover-probe-{}",
            self.probes.fetch_add(1, Ordering::SeqCst) + 1
        ))
    }

    /// The id of the next request.
    pub(crate) fn request_id(&self) -> Value {
        Value::from(self.next.fetch_add(1, Ordering::SeqCst))
    }

    /// Sends one request and returns its result; an error for any other answer.
    pub(crate) async fn request(
        &self,
        method: &str,
        params: Object,
        id: Value,
        extra: Vec<(String, String)>,
    ) -> Result<Object, RpcError> {
        let id = Value::from(format!("{}{}", self.tag, json_text(&id)));
        let name = params.get("name").and_then(Value::as_str).filter(|_| method == "tools/call");
        let mut headers: BTreeMap<String, String> =
            request_headers(method, name).into_iter().collect();
        headers.extend(extra);
        let caller = self.headers.as_ref().map(|headers| headers()).unwrap_or_default();
        headers.extend(caller.into_iter().map(|(key, value)| (key.to_lowercase(), value)));
        let body = json_text(&request_body(id.clone(), method, params)).into_bytes();
        let request = HttpRequest {
            method: "POST".to_owned(),
            url: self.url.clone(),
            headers: headers.into_iter().collect(),
            body,
        };
        // The SDK reports a transport failure of the discovery probe with its own prefix.
        let probe =
            if method == "server/discover" { "Version negotiation probe failed: " } else { "" };
        let response = self
            .transport
            .send(request)
            .await
            .map_err(|error| RpcError::new(format!("{probe}{error}")))?;
        let status = response.status;
        let kind =
            response.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case("content-type"));
        let kind =
            kind.map(|(_, kind)| kind.split(';').next().unwrap_or_default().trim().to_lowercase());
        if (300..400).contains(&status) {
            return Err(RpcError::new(format!(
                "the MCP server answered HTTP {status}, a redirect lugos does not follow"
            )));
        }
        let answer = if status < 300 && kind.as_deref() == Some("text/event-stream") {
            sse_answer(response.body, &id).await?
        } else {
            let text = text_of(response.body).await?;
            serde_json::from_str(&text).map_err(|_| {
                let shown: String = text.chars().take(200).collect();
                RpcError::new(format!("the MCP server answered HTTP {status}: {shown}"))
            })?
        };
        let answer = match answer {
            Value::Object(answer) if status < 300 || answer.contains_key("error") => answer,
            _ => {
                let text =
                    format!("the MCP server answered HTTP {status} without a JSON-RPC answer");
                return Err(RpcError::new(text));
            }
        };
        if answer.get("id") != Some(&id) {
            // The SDK sets aside an answer to no request it sent; the request then fails (D-52).
            let shown = json_text(&Value::Object(answer));
            return Err(RpcError::new(format!(
                "Received a response for an unknown message ID: {shown}"
            )));
        }
        result_of(answer, method)
    }
}

async fn text_of(mut body: HttpBody) -> Result<String, RpcError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = body.next().await {
        bytes.extend(chunk.map_err(|error| RpcError::new(error.to_string()))?);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The first message of an SSE stream that answers `id`; the stream is dropped after it.
async fn sse_answer(mut body: HttpBody, id: &Value) -> Result<Value, RpcError> {
    let (mut buffer, mut data) = (Vec::<u8>::new(), Vec::<String>::new());
    // A CR that ended the last chunk: an LF beginning the next one ends the same line.
    let mut after_cr = false;
    while let Some(chunk) = body.next().await {
        buffer.extend(chunk.map_err(|error| RpcError::new(error.to_string()))?);
        if after_cr && !buffer.is_empty() {
            after_cr = false;
            if buffer[0] == b'\n' {
                buffer.remove(0);
            }
        }
        while let Some(end) = buffer.iter().position(|byte| *byte == b'\n' || *byte == b'\r') {
            let line = String::from_utf8_lossy(&buffer[..end]).into_owned();
            let crlf = buffer[end] == b'\r' && buffer.get(end + 1) == Some(&b'\n');
            after_cr = buffer[end] == b'\r' && end + 1 == buffer.len();
            buffer.drain(..end + 1 + usize::from(crlf));
            if let Some(field) = line.strip_prefix("data:") {
                data.push(field.strip_prefix(' ').unwrap_or(field).to_owned());
            } else if line.is_empty() && !data.is_empty() {
                let text = std::mem::take(&mut data).join("\n");
                let message: Value = serde_json::from_str(&text).map_err(|error| {
                    RpcError::new(format!("the MCP server sent an event that is not JSON: {error}"))
                })?;
                if message.is_object() && message.get("id") == Some(id) {
                    return Ok(message);
                }
            }
        }
    }
    Err(RpcError::new("the MCP server closed its event stream without answering"))
}
