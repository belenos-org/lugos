// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The ported conformance scenarios, run against the hand-written in-process server. The reference
//! reproduces each scenario on the official server SDK, from its vendored `scenarios.ts`; here each
//! scenario's server lists the tools the SDK listed, verbatim, as the fixture recorded them, and
//! the scenario's checks are evaluated on the requests it received (as `python/mcp/tests/support/
//! live.py` does).
#![allow(dead_code)]

use crate::support::checks::{failed_checks, sent_from, verdicts_of};
use crate::support::{McpServer, agent, tool_results_in, turns_of};
use futures::executor::block_on;
use lugos_core::{RunOptions, RunResult, Tool};
use lugos_mcp::{McpOptions, connect_mcp};
use lugos_testing::FakeModel;
use serde_json::{Value, json};
use std::sync::Arc;

/// The URL every ported scenario connects to.
pub const MCP_URL: &str = "http://mcp.test/mcp";

/// The tools the SDK server listed, from the fixture's `tools/list` answers.
pub fn listed_tools(fixture: &Value) -> Vec<Value> {
    let mut tools = Vec::new();
    for exchange in fixture["exchanges"].as_array().expect("exchanges") {
        let body = exchange["request"]["body"].as_str().unwrap_or_default();
        let Some(answer) = exchange["response"]["body"].as_str() else { continue };
        if !body.contains("\"tools/list\"") {
            continue;
        }
        let answer: Value = serde_json::from_str(answer).expect("a JSON answer");
        tools.extend(answer["result"]["tools"].as_array().expect("tools").iter().cloned());
    }
    tools
}

/// The scenario's checks that fail on the requests `server` received.
pub fn failed_on(server: &McpServer, fixture: &Value) -> Vec<String> {
    let sent: Vec<_> =
        server.requests().iter().map(|recorded| sent_from(&recorded.request)).collect();
    let name = fixture["scenario"].as_str().expect("a scenario");
    failed_checks(&fixture["checks"], &verdicts_of(name, &sent))
}

/// A run's stop reason and the tool results its model's second request received.
pub fn summary_of(result: &RunResult, model: &FakeModel) -> Value {
    let requests = model.requests();
    json!({ "stopReason": result.stop_reason, "toolResults": tool_results_in(requests.get(1)) })
}

/// What a scenario run left: the tools, the run's result and its model.
pub struct Ran {
    pub tools: Vec<Arc<dyn Tool>>,
    pub result: RunResult,
    pub model: Arc<FakeModel>,
}

/// Connects to `server`, runs the scenario's scripted agent once, and closes.
pub fn run_scenario(fixture: &Value, server: &Arc<McpServer>) -> Ran {
    let connection =
        block_on(connect_mcp(McpOptions::new(MCP_URL, server.clone()))).expect("connected");
    let tools = connection.tools.clone();
    let (agent, model) = agent(&tools, turns_of(&fixture["script"]));
    let result =
        block_on(agent.run("Use the tools.", RunOptions::default()).expect("a run").result());
    connection.close();
    Ran { tools, result, model }
}
