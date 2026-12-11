// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/conformance/tools-call.test.ts
//!
//! FR-CF2: the `tools_call` and `request-metadata` client scenarios, ported in process. Each
//! scenario's server lists the tools the official server SDK listed, behind the transport given
//! to `connect_mcp`, and every asserted check of the fixture is evaluated on the requests it
//! received.

mod scenario_runs;
mod support;

use lugos_core::HttpResponse;
use scenario_runs::{failed_on, listed_tools, run_scenario, summary_of};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::{McpServer, Recorded, Retry, json_response, scenario, text_result};

/// The `tools_call` mock's answer: the sum, as text.
fn add_numbers(name: &str, args: &Map<String, Value>, _: &Retry) -> Option<Result<Value, String>> {
    if name != "add_numbers" {
        return Some(Err(format!("Unknown tool: {name}")));
    }
    let (a, b) = (&args["a"], &args["b"]);
    let sum = match (a.as_i64(), b.as_i64()) {
        (Some(a), Some(b)) => json!(a + b),
        _ => json!(a.as_f64().expect("a number") + b.as_f64().expect("a number")),
    };
    Some(Ok(text_result(&format!("The sum of {a} and {b} is {sum}"))))
}

/// The `request-metadata` scenario's first answer, whatever the request: -32022. A hand-written
/// wire answer: a server never rejects a version it supports.
fn reject_first(recorded: &Recorded, index: usize) -> Option<HttpResponse> {
    if index > 0 {
        return None;
    }
    let requested = recorded.header("mcp-protocol-version").unwrap_or_default();
    let error = json!({
        "code": -32022,
        "message": "Unsupported protocol version",
        "data": { "supported": ["2026-07-28"], "requested": requested },
    });
    Some(json_response(
        &json!({ "jsonrpc": "2.0", "id": recorded.body["id"], "error": error }),
        400,
    ))
}

/// FR-CF2: given the tools_call and request-metadata scenarios reproduced on the official server
/// SDK, when connectMcp connects and a run calls a tool, then every check of both scenarios in the
/// fixture holds on the recorded requests and results
#[test]
fn the_tools_call_and_request_metadata_scenarios() {
    let tools = scenario("tools_call");
    let server =
        Arc::new(McpServer::new("tools_call", listed_tools(&tools)).answering(add_numbers));
    let ran = run_scenario(&tools, &server);
    assert_eq!(failed_on(&server, &tools), Vec::<String>::new());
    assert_eq!(json!([summary_of(&ran.result, &ran.model)]), tools["runs"]);

    let metadata = scenario("request-metadata");
    let server = Arc::new(
        McpServer::new("request-metadata", listed_tools(&metadata))
            .answering(add_numbers)
            .with_wire(reject_first),
    );
    let ran = run_scenario(&metadata, &server);
    assert_eq!(failed_on(&server, &metadata), Vec::<String>::new());
    assert!(server.requests()[1..].iter().any(|recorded| recorded.method() == Some("tools/call")));
    assert_eq!(json!([summary_of(&ran.result, &ran.model)]), metadata["runs"]);
}
