// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/unit/distinct-ids.test.ts
//!
//! Request ids unique across connections (ADR 0010, amendment of 2026-12-02). The reference wraps
//! the SDK's transport; Rust writes the wire itself, so the rule is read on the wire: each
//! connection tags every JSON-RPC request id with `lugos-<id>:` and the id's JSON text, an answer
//! is matched on the tagged id, and the other messages of an event stream pass by. Rust sends no
//! cancellation notification: an aborted request is dropped (ADR 0027, section 3).

mod support;

use futures::executor::block_on;
use lugos_core::ToolOutput;
use lugos_mcp::{McpOptions, connect_mcp};
use lugos_testing::sequential_ids;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{McpServer, Recorded, sse_response, tool};

/// The ids a server received, in order.
fn ids_of(server: &McpServer) -> Vec<Value> {
    server.requests().iter().map(|recorded| recorded.body["id"].clone()).collect()
}

/// tags request ids and cancellations, restores response ids, and passes everything else through
/// to the inner transport
#[test]
fn tags_and_restores_ids() {
    let ids = Arc::new(sequential_ids("T"));
    let mut seen = Vec::new();
    for _ in 0..2 {
        let server = Arc::new(McpServer::new("ids", vec![tool("a", None, json!({}))]));
        let mut options = McpOptions::<()>::new("http://ids.test/mcp", server.clone());
        options.ids = ids.clone();
        let connection = block_on(connect_mcp(options)).expect("connected");
        let ctx =
            lugos_core::ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned());
        let output = block_on(connection.tools[0].execute(json!({}), ctx)).expect("an output");
        assert!(matches!(output, ToolOutput::Value(_)), "{output:?}");
        seen.push(ids_of(&server));
    }
    assert_eq!(
        seen,
        [
            [
                json!("lugos-T1:\"server-discover-probe-1\""),
                json!("lugos-T1:0"),
                json!("lugos-T1:1")
            ],
            [
                json!("lugos-T2:\"server-discover-probe-1\""),
                json!("lugos-T2:0"),
                json!("lugos-T2:1")
            ],
        ]
    );

    // In an event stream, a server request, a notification and an answer to another id pass by;
    // the answer to the tagged id is the tool call's.
    let streamed = |recorded: &Recorded, _: usize| {
        (recorded.method() == Some("tools/call")).then(|| {
            let id = recorded.body["id"].clone();
            let result = json!({ "resultType": "complete", "content": [{ "type": "text", "text": "tagged" }] });
            sse_response(
                &[
                    json!({ "jsonrpc": "2.0", "id": 3, "method": "ping" }),
                    json!({ "jsonrpc": "2.0", "method": "notifications/message", "params": {} }),
                    json!({ "jsonrpc": "2.0", "id": 1, "result": { "resultType": "complete" } }),
                    json!({ "jsonrpc": "2.0", "id": id, "result": result }),
                ],
                5,
            )
        })
    };
    let server =
        Arc::new(McpServer::new("ids", vec![tool("a", None, json!({}))]).with_wire(streamed));
    let connection = block_on(connect_mcp(McpOptions::<()>::new("http://ids.test/mcp", server)))
        .expect("connected");
    let ctx = lugos_core::ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned());
    let output = block_on(connection.tools[0].execute(json!({}), ctx)).expect("an output");
    let ToolOutput::Value(value) = output else { panic!("a value, not {output:?}") };
    assert_eq!(value, json!([{ "type": "text", "text": "tagged" }]));

    // A JSON answer under the untagged id answers no request lugos sent (D-52).
    let untagged = |recorded: &Recorded, _: usize| {
        (recorded.method() == Some("tools/call")).then(|| {
            let answer = json!({ "jsonrpc": "2.0", "id": 1, "result": { "resultType": "complete", "content": [] } });
            support::json_response(&answer, 200)
        })
    };
    let server =
        Arc::new(McpServer::new("ids", vec![tool("a", None, json!({}))]).with_wire(untagged));
    let connection = block_on(connect_mcp(McpOptions::<()>::new("http://ids.test/mcp", server)))
        .expect("connected");
    let ctx = lugos_core::ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "r:1:0".to_owned());
    let output = block_on(connection.tools[0].execute(json!({}), ctx)).expect("an output");
    let ToolOutput::Error(error) = output else { panic!("an error, not {output:?}") };
    assert!(
        error.message.starts_with("Received a response for an unknown message ID: "),
        "{}",
        error.message
    );
}
