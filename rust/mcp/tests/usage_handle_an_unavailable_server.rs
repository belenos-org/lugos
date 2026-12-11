// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/handle-an-unavailable-server.test.ts
//!
//! Task: handle a server lugos cannot use: one that speaks only an older MCP revision, and one
//! that cannot be reached. Both fail `connect_mcp` with `mcp_unavailable`, through the caller's
//! transport only. A Rust crate has no module scope to pollute; what the reference checks of its
//! import (no global, no timer, no fetch of its own) is checked here as no request and no
//! `sleep` but the caller's transport's, and no attempt on a network denial.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use lugos_mcp::{McpError, McpOptions, connect_mcp};
use lugos_testing::deny_network;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::json_response;

const URL: &str = "http://mcp.test/mcp";

/// A server that speaks only MCP 2025-11-25: it completes that version's handshake
/// (`initialize`, then `notifications/initialized`) and lists one tool, so a client that fell
/// back to it would connect. Before the handshake, it refuses every request.
#[derive(Default)]
struct OlderServer {
    methods: Mutex<Vec<String>>,
    sleeps: AtomicUsize,
}

impl HttpTransport for OlderServer {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let body: Value = serde_json::from_slice(&request.body).unwrap_or_default();
        let method = body["method"].as_str().unwrap_or_default().to_owned();
        self.methods.lock().expect("unpoisoned").push(method.clone());
        let session = request
            .headers
            .iter()
            .any(|(key, value)| key == "mcp-session-id" && value == "session-1");
        let answer = match method.as_str() {
            "initialize" => json_response(
                &json!({ "jsonrpc": "2.0", "id": body["id"], "result": {
                    "protocolVersion": "2025-11-25",
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "older", "version": "1.0.0" },
                } }),
                200,
            ),
            "tools/list" if session => json_response(
                &json!({ "jsonrpc": "2.0", "id": body["id"], "result": {
                    "tools": [{ "name": "old", "inputSchema": { "type": "object" } }],
                } }),
                200,
            ),
            _ => {
                let error =
                    json!({ "code": -32000, "message": "Bad Request: Server not initialized" });
                json_response(&json!({ "jsonrpc": "2.0", "id": null, "error": error }), 400)
            }
        };
        future::ready(Ok(answer)).boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        self.sleeps.fetch_add(1, Ordering::SeqCst);
        future::ready(()).boxed()
    }
}

/// A transport whose every request fails, as one to a host that does not resolve.
#[derive(Default)]
struct Unreachable {
    attempts: AtomicUsize,
    sleeps: AtomicUsize,
}

impl HttpTransport for Unreachable {
    fn send(&self, _: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.attempts.fetch_add(1, Ordering::SeqCst);
        future::ready(Err::<HttpResponse, BoxError>("getaddrinfo ENOTFOUND mcp.test".into()))
            .boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        self.sleeps.fetch_add(1, Ordering::SeqCst);
        future::ready(()).boxed()
    }
}

/// FR-MCP9: given a fresh module scope, a server that speaks only 2025-11-25 and an unreachable URL (a fetch that rejects), when @lugos/mcp is imported and connectMcp is called, then the import adds no globalThis key, starts no timer and calls no fetch; both connections reject with LugosError code mcp_unavailable; the only fetch called is the caller’s
#[test]
fn fr_mcp9_an_unavailable_server() {
    let denial = deny_network();
    let older = Arc::new(OlderServer::default());
    let refused: McpError =
        block_on(connect_mcp(McpOptions::<()>::new(URL, older.clone()))).err().expect("refused");
    assert_eq!((refused.code(), refused.name()), ("mcp_unavailable", "LugosError"));
    let methods = older.methods.lock().expect("unpoisoned").clone();
    assert!(!methods.is_empty());
    // Pinned to 2026-07-28: the client never falls back to the 2025-11-25 handshake.
    assert!(!methods.iter().any(|method| method == "initialize"));

    let unreachable = Arc::new(Unreachable::default());
    let down = block_on(connect_mcp(McpOptions::<()>::new(URL, unreachable.clone())))
        .err()
        .expect("refused");
    assert_eq!(down.code(), "mcp_unavailable");
    assert_eq!(
        down.message(),
        format!(
            "MCP server {URL}: Version negotiation probe failed: getaddrinfo ENOTFOUND mcp.test"
        )
    );
    assert!(unreachable.attempts.load(Ordering::SeqCst) > 0);

    // No timer, and nothing reaches the network but through the caller's transport.
    assert_eq!(older.sleeps.load(Ordering::SeqCst) + unreachable.sleeps.load(Ordering::SeqCst), 0);
    assert!(denial.attempts().is_empty());
}
