// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The seven applicable MCP scenarios, replayed through a fake transport (FR-RPP6). Each fixture
//! holds the exchanges the reference had with the official server SDK; Rust replays the server's
//! answers, as the fixture generator drove the reference (`scripts/conformance/wave4/mcp.ts`:
//! `sequential_ids("conn-")`, each scenario's scripted agent over the listed tools), and must send
//! the reference's requests, list the same tools, give each run's model the same tool results,
//! and pass every check of the scenario.

mod support;

use futures::executor::block_on;
use lugos_core::{RunOptions, RunResult, Tool};
use lugos_mcp::{McpOptions, connect_mcp};
use lugos_testing::{FakeModel, deny_network, fake_model, sequential_ids};
use serde_json::{Value, json};
use std::sync::Arc;
use support::checks::{failed_checks, sent_of, verdicts_of};
use support::{
    Replay, requests_of, resume_approved, scenario, scripted_agent, tool_results_in, turns_of,
};

const NAMES: [&str; 7] = [
    "tools_call",
    "request-metadata",
    "sep-2322-client-request-state",
    "http-standard-headers",
    "http-custom-headers",
    "http-invalid-tool-headers",
    "json-schema-ref-no-deref",
];

/// A scenario replayed in Rust: the fixture, the transport, the tools and each run.
struct Replayed {
    fixture: Value,
    replay: Arc<Replay>,
    tools: Vec<Arc<dyn Tool>>,
    runs: Vec<(RunResult, Arc<FakeModel>)>,
}

impl Replayed {
    /// What the model sees of the listed tools, in the fixture's form.
    fn listed(&self) -> Vec<Value> {
        self.tools
            .iter()
            .map(|tool| {
                let spec = tool.spec();
                json!({
                    "name": spec.name,
                    "description": spec.description,
                    "inputSchema": spec.input_schema,
                    "effect": tool.effect(),
                })
            })
            .collect()
    }

    /// Each run's stop reason and the tool results its model's second request received.
    fn summaries(&self) -> Vec<Value> {
        self.runs
            .iter()
            .map(|(result, model)| {
                let requests = model.requests();
                json!({ "stopReason": result.stop_reason, "toolResults": tool_results_in(requests.get(1)) })
            })
            .collect()
    }

    /// The scenario's checks that fail on the requests Rust sent, with their recorded answers.
    fn failed_checks(&self) -> Vec<String> {
        let exchanges = self.fixture["exchanges"].as_array().expect("exchanges");
        let sent: Vec<_> = self
            .replay
            .sent()
            .iter()
            .enumerate()
            .map(|(index, request)| {
                let response = exchanges
                    .get(index)
                    .map_or(Value::Null, |exchange| exchange["response"].clone());
                sent_of(request, &response)
            })
            .collect();
        let name = self.fixture["scenario"].as_str().expect("a scenario");
        failed_checks(&self.fixture["checks"], &verdicts_of(name, &sent))
    }
}

/// Replays the scenario `name` in Rust, as the generator ran it on the reference.
fn replay_scenario(name: &str) -> Replayed {
    let fixture = scenario(name);
    let replay = Replay::new(&fixture["exchanges"]);
    let mut options = McpOptions::new(fixture["url"].as_str().expect("a URL"), replay.clone());
    options.ids = Arc::new(sequential_ids("conn-"));
    let connection = block_on(connect_mcp(options)).expect("connected");
    let tools = connection.tools.clone();
    let script = &fixture["script"];
    let runs = if name == "sep-2322-client-request-state" {
        let agent =
            |key: &str| scripted_agent(&tools, turns_of(&script[key]), "mr-", "assistant", 4);
        let ((echo, echo_model), (no_state, no_state_model), (other, other_model)) =
            (agent("echo"), agent("noState"), agent("other"));
        let run = |agent: &lugos_core::Agent, input: &str| {
            block_on(agent.run(input, RunOptions::default()).expect("a run").result())
        };
        let echo_asked = run(&echo, "Echo the state.");
        let no_state_asked = run(&no_state, "Use no state.");
        let content = json!({ "confirmed": true });
        let (echoed, stateless, unrelated) = block_on(futures::future::join3(
            resume_approved(&echo, echo_asked.state.as_ref().expect("a state"), content.clone())
                .result(),
            resume_approved(&no_state, no_state_asked.state.as_ref().expect("a state"), content)
                .result(),
            other.run("Call the other tools.", RunOptions::default()).expect("a run").result(),
        ));
        vec![
            (echo_asked, Arc::new(fake_model(vec![]))),
            (no_state_asked, Arc::new(fake_model(vec![]))),
            (echoed, echo_model),
            (stateless, no_state_model),
            (unrelated, other_model),
        ]
    } else {
        let (agent, model) = scripted_agent(&tools, turns_of(script), "cf-", "assistant", 4);
        vec![(
            block_on(agent.run("Use the tools.", RunOptions::default()).expect("a run").result()),
            model,
        )]
    };
    connection.close();
    Replayed { fixture, replay, tools, runs }
}

/// FR-RPP6: given the mcp entries and the seven scenarios of conformance/fixtures/mcp/scenarios/
/// replayed through a replaying HttpTransport, when Rust tests run connect_mcp and a run's tool
/// calls, then every request equals the reference's (method, URL, the scenario's headers, body as
/// canonical JSON, ids from sequential_ids), every check of the scenario holds, no request reaches
/// the $ref URL, and nothing leaves but through the transport
#[test]
fn fr_rpp6_the_scenarios_replayed() {
    for name in NAMES {
        let denial = deny_network();
        let replayed = replay_scenario(name);
        assert_eq!(replayed.replay.sent(), requests_of(&replayed.fixture["exchanges"]), "{name}");
        assert_eq!(replayed.failed_checks(), Vec::<String>::new(), "{name}");
        assert_eq!(Value::Array(replayed.listed()), replayed.fixture["listed"], "{name}");
        assert_eq!(Value::Array(replayed.summaries()), replayed.fixture["runs"], "{name}");
        assert!(denial.attempts().is_empty(), "{name}");
    }
}
