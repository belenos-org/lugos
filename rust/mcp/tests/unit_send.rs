// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-RPP13: every public future of `lugos-mcp` is `Send` (ADR 0027, section 3), checked at compile
//! time, and each runs on a thread of its own, as a multi-threaded executor would run it.

mod support;

use futures::executor::block_on;
use lugos_core::{ToolContext, ToolOutput};
use lugos_mcp::{McpConnection, McpOptions, connect_mcp};
use serde_json::json;
use std::future::Future;
use std::sync::Arc;
use support::{McpServer, tool};

/// Fails to compile unless `future` is `Send` and `'static`.
fn send<F: Future + Send + 'static>(future: F) -> F {
    future
}

/// FR-RPP13: given connect_mcp and a listed tool's execute, when their futures are checked at
/// compile time and each is driven on another thread, then each is Send and 'static, and they
/// list and call the server's tool
#[test]
fn fr_rpp13_every_public_future_is_send() {
    let server = Arc::new(McpServer::new("send", vec![tool("echo", None, json!({}))]));
    let connecting =
        send(connect_mcp(McpOptions::<()>::new("http://send.test/mcp", server.clone())));
    let connection: McpConnection = std::thread::spawn(move || block_on(connecting))
        .join()
        .expect("joined")
        .expect("connected");
    let names: Vec<String> = connection.tools.iter().map(|tool| tool.spec().name.clone()).collect();
    assert_eq!(names, ["echo"]);
    let context = ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "k1".to_owned());
    let executing = send(connection.tools[0].execute(json!({}), context));
    let output = std::thread::spawn(move || block_on(executing)).join().expect("joined");
    let ToolOutput::Value(value) = output.expect("a result") else { panic!("a value") };
    assert_eq!(value, json!([{ "type": "text", "text": "ok" }]));
}
