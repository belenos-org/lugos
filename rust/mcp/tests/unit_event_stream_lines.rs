// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The SSE reader's line ends after M22's independent judgment (M22 T9, finding N7): a CR that
//! ends one chunk and the LF that begins the next are one line end, as the event-stream format
//! reads CRLF, so the LF is no empty line that would dispatch the event before its last `data:`
//! line arrives.

mod support;

use futures::executor::block_on;
use lugos_core::{HttpResponse, Tool};
use lugos_mcp::{McpOptions, connect_mcp};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{McpServer, Recorded, body, call_once, tool};

/// The answer to `recorded` as an SSE stream whose event spans two `data:` lines ending in CRLF,
/// cut into chunks after each CR.
fn split_after_cr(recorded: &Recorded) -> HttpResponse {
    let id = recorded.body["id"].to_string();
    let text = format!(
        "event: message\r\ndata: {{\"jsonrpc\":\"2.0\",\"id\":{id},\r\ndata: \"result\":{{\"resultType\":\"complete\",\"content\":[{{\"type\":\"text\",\"text\":\"whole\"}}]}}}}\r\n\r\n"
    );
    let mut chunks: Vec<Vec<u8>> = Vec::new();
    let mut chunk = Vec::new();
    for byte in text.bytes() {
        chunk.push(byte);
        if byte == b'\r' {
            chunks.push(std::mem::take(&mut chunk));
        }
    }
    chunks.push(chunk);
    let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
    HttpResponse { status: 200, headers, body: body(chunks) }
}

/// FR-RPP7: given an SSE body and a JSON body, when a chunk ends with the CR of a CRLF and the next
/// begins with its LF, then both bodies read alike: the event's two data lines make one JSON
/// answer
#[test]
fn fr_rpp7_a_crlf_split_between_chunks() {
    let server = Arc::new(McpServer::new("split", vec![tool("echo", None, json!({}))]).with_wire(
        |recorded: &Recorded, _| {
            (recorded.method() == Some("tools/call")).then(|| split_after_cr(recorded))
        },
    ));
    let options = McpOptions::<()>::new("http://split.test/mcp", server.clone());
    let connection = block_on(connect_mcp(options)).expect("connected");
    let tools: Vec<Arc<dyn Tool>> = connection.tools.clone();
    let outputs: Vec<Value> = call_once(&tools, "echo", json!({}));
    assert_eq!(outputs, [json!([{ "type": "text", "text": "whole" }])]);
}
