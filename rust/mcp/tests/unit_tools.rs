// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/unit/tools.test.ts
//!
//! A listed tool's `inputSchema`: kept verbatim as the core tool's input schema, and refused,
//! naming the tool, when it is not a JSON object. The reference tests its private `schemaOf` with
//! values JSON text cannot hold; Rust reads the listing from the wire, where a schema that is not
//! an object (a string, or missing) is the case it can meet.

mod support;

use futures::executor::block_on;
use lugos_mcp::{McpOptions, connect_mcp};
use serde_json::json;
use std::sync::Arc;
use support::{McpServer, tool};

/// keeps a JSON inputSchema verbatim and refuses one that is not JSON, naming the tool
#[test]
fn keeps_a_json_input_schema_and_refuses_another() {
    let input_schema =
        json!({ "type": "object", "properties": { "tags": { "type": "array", "items": [] } } });
    let tagged = tool("tagged", None, json!({ "inputSchema": input_schema }));
    let server = Arc::new(McpServer::new("tools", vec![tagged]));
    let connection = block_on(connect_mcp(McpOptions::<()>::new("http://tools.test/mcp", server)))
        .expect("connected");
    assert_eq!(json!(connection.tools[0].spec().input_schema), input_schema);

    for odd in [json!({ "inputSchema": "object" }), json!({ "inputSchema": null })] {
        let server = Arc::new(McpServer::new("tools", vec![tool("odd", None, odd)]));
        let error = block_on(connect_mcp(McpOptions::<()>::new("http://tools.test/mcp", server)))
            .err()
            .expect("refused");
        assert_eq!(error.code(), "config_invalid");
        assert_eq!(error.message(), "MCP tool \"odd\" has an inputSchema that is not JSON");
    }
}
