// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/conformance/json-schema-ref.test.ts
//!
//! FR-CF5: the `json-schema-ref-no-deref` client scenario, ported in process. The server lists a
//! tool whose `inputSchema` refers to a canary URL on its own origin; neither the transport nor any
//! network API is asked for it, and the model sees the `$ref` unchanged.

mod scenario_runs;
mod support;

use lugos_core::HttpResponse;
use lugos_testing::deny_network;
use scenario_runs::{MCP_URL, failed_on, listed_tools, run_scenario, summary_of};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{McpServer, Recorded, json_response, scenario, text_result};

/// The hand-written wire answer of the canary the scenario serves.
fn canary(recorded: &Recorded, _: usize) -> Option<HttpResponse> {
    let document = json!({
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "properties": { "displayName": { "type": "string" } },
    });
    recorded
        .request
        .url
        .contains("/canary/profile-schema.json")
        .then(|| json_response(&document, 200))
}

/// FR-CF5: given the json-schema-ref-no-deref scenario, a tool whose inputSchema holds a $ref to a
/// URL, when connectMcp lists it and a run’s model receives and calls it, then the model’s tool
/// definition holds the $ref unchanged and no request is made to its URL, as the recorded requests
/// and denyNetwork show
#[test]
fn the_json_schema_ref_scenario() {
    let fixture = scenario("json-schema-ref-no-deref");
    let listed = listed_tools(&fixture);
    assert_eq!(listed.len(), 1);
    let listed = &listed[0];
    assert!(listed["inputSchema"].to_string().contains("$ref"));
    let denial = deny_network();
    let server = Arc::new(
        McpServer::new("json-schema-ref-no-deref", vec![listed.clone()])
            .answering(|_, _, _| Some(Ok(text_result("user u-1"))))
            .with_wire(canary),
    );
    let ran = run_scenario(&fixture, &server);
    assert_eq!(failed_on(&server, &fixture), Vec::<String>::new());
    assert!(server.requests().iter().all(|recorded| recorded.request.url == MCP_URL));
    assert!(denial.attempts().is_empty());
    let schemas: Vec<Value> =
        ran.tools.iter().map(|tool| Value::Object(tool.spec().input_schema)).collect();
    assert_eq!(schemas, [listed["inputSchema"].clone()]);
    let requests = ran.model.requests();
    let [spec] = requests[0].tools.as_slice() else { panic!("one tool offered") };
    assert_eq!(
        (json!(spec.name), json!(spec.description), Value::Object(spec.input_schema.clone())),
        (listed["name"].clone(), listed["description"].clone(), listed["inputSchema"].clone())
    );
    assert_eq!(json!([summary_of(&ran.result, &ran.model)]), fixture["runs"]);
}
