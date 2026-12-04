// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/contract.test.ts
//!
//! FR-A4: the model port contract, run against chat over cassettes written for its scenarios,
//! read in place. The reference registers one test per case; here one test runs every case and
//! names each that fails.

mod support;

use futures::executor::block_on;
use futures::stream::BoxStream;
use lugos_core::{ModelPort, ModelRequest, ModelStreamPart};
use lugos_provider_http::{HttpProviderConfig, ModelOptions, http_provider, resolvable};
use lugos_testing::{ModelPortScenario, model_port_contract};
use std::sync::Arc;
use support::{BASE_URL, Replay};

/// The chat model of a scenario, as the contract takes a port.
struct Port(Arc<dyn ModelPort>);

impl ModelPort for Port {
    fn id(&self) -> &str {
        self.0.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.0.stream(request)
    }
}

fn port(scenario: &ModelPortScenario) -> Port {
    let replay = Replay::new(&format!("contract/{}", scenario.name.replace(' ', "-")));
    let mut config = HttpProviderConfig::new(BASE_URL, Arc::new(replay));
    config.name = "scaleway".to_owned();
    config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
    let provider = http_provider(config).expect("a provider");
    Port(
        provider
            .chat("mistral-small-3.2-24b-instruct-2506", ModelOptions::default())
            .expect("a model"),
    )
}

/// FR-A4: given the provider over contract cassettes, when the contract case "${name}" runs, then
/// it passes
#[test]
fn contract_cases_pass() {
    let cases = model_port_contract(port);
    assert!(!cases.is_empty());
    let failures: Vec<String> = cases
        .iter()
        .filter_map(|case| {
            block_on(case.run()).err().map(|error| format!("{}: {error}", case.name))
        })
        .collect();
    assert_eq!(failures, Vec::<String>::new());
}
