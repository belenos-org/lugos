// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/conformance/http-headers.test.ts
//!
//! FR-CF4: the SEP-2243 HTTP header client scenarios, ported in process. Each scenario's tools are
//! served verbatim behind the transport given to `connect_mcp`, and every asserted check of the
//! fixture is evaluated on the received requests' headers. The standard-headers server answers
//! over SSE, the others in JSON.

mod scenario_runs;
mod support;

use lugos_core::StopReason;
use scenario_runs::{failed_on, listed_tools, run_scenario, summary_of};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{McpServer, scenario, text_result};

/// Methods a 2026-07-28 client never sends to these servers.
const NEVER_SENT: [&str; 6] = [
    "initialize",
    "notifications/initialized",
    "resources/list",
    "resources/read",
    "prompts/list",
    "prompts/get",
];

/// The scenario's server, answering every tool call with `text`.
fn server(fixture: &Value, text: &'static str) -> McpServer {
    let name = fixture["scenario"].as_str().expect("a scenario");
    McpServer::new(name, listed_tools(fixture))
        .answering(move |_, _, _| Some(Ok(text_result(text))))
}

/// FR-CF4: given the http-standard-headers, http-custom-headers and http-invalid-tool-headers
/// scenarios reproduced on the official server SDK, when connectMcp connects and runs call the
/// tools, then every check holds on the recorded raw requests’ headers and the tools with invalid
/// header declarations are not among the listed tools
#[test]
fn the_http_header_scenarios() {
    let standard = scenario("http-standard-headers");
    let served = Arc::new(server(&standard, "Headers test completed").streaming());
    let ran = run_scenario(&standard, &served);
    assert_eq!(failed_on(&served, &standard), Vec::<String>::new());
    for recorded in served.requests() {
        assert_eq!(recorded.header("mcp-method").as_deref(), recorded.method());
    }
    for method in NEVER_SENT {
        assert!(served.calls(method).is_empty(), "{method}");
    }
    assert_eq!(json!([summary_of(&ran.result, &ran.model)]), standard["runs"]);

    let custom = scenario("http-custom-headers");
    let served = Arc::new(server(&custom, "Custom headers test completed"));
    let ran = run_scenario(&custom, &served);
    assert_eq!(failed_on(&served, &custom), Vec::<String>::new());
    let written: Vec<Value> = custom["script"][0]
        .as_array()
        .expect("a turn")
        .iter()
        .filter_map(|part| part.get("input")?.as_str())
        .map(|input| serde_json::from_str(input).expect("JSON arguments"))
        .collect();
    let received: Vec<Value> = served
        .calls("tools/call")
        .iter()
        .map(|recorded| recorded.params()["arguments"].clone())
        .collect();
    assert_eq!(received, written);
    assert_eq!(ran.result.stop_reason, Some(StopReason::End));

    let invalid = scenario("http-invalid-tool-headers");
    let served = Arc::new(server(&invalid, "Tool call received"));
    let ran = run_scenario(&invalid, &served);
    assert_eq!(failed_on(&served, &invalid), Vec::<String>::new());
    let names: Vec<String> = ran.tools.iter().map(|tool| tool.spec().name).collect();
    assert_eq!(names, ["valid_tool"]);
    let offered: Vec<String> =
        ran.model.requests()[0].tools.iter().map(|spec| spec.name.clone()).collect();
    assert_eq!(offered, ["valid_tool"]);
    assert_eq!(ran.result.stop_reason, Some(StopReason::End));
}
