// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/acceptance/import.test.ts
//!
//! Using the crate, and the caller's effect and approval (ADR 0011, sections 6 and 7): FR-A2A11.
//! Rust has no module scope to evaluate, so the counterparts of the reference's globals, timers
//! and fetch are the crate's sources: no `static`, no thread, no runtime and no socket. The
//! suite's denial is `lugos_testing::deny_network`, a transport: the crate reaches the network only
//! through the one its caller passes, here the test transport, and the denial records nothing.

mod support;

use futures::executor::block_on;
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{Effect, RunResult, StopReason, Tool};
use lugos_testing::deny_network;
use serde_json::json;
use std::path::Path;
use std::sync::Arc;
use support::{
    AGENT_URL, TckExecutor, TestTransport, a2a_server, agent_card, call_turn, run, scripted_agent,
    text_turn,
};

/// Every Rust source of the crate, as `(path, text)`.
fn sources(folder: &Path) -> Vec<(String, String)> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(folder).expect("a folder") {
        let path = entry.expect("an entry").path();
        if path.is_dir() {
            found.extend(sources(&path));
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            found
                .push((path.display().to_string(), std::fs::read_to_string(&path).expect("UTF-8")));
        }
    }
    found
}

fn run_once(tool: Arc<dyn Tool>) -> RunResult {
    let script = vec![call_turn("weather", json!("tck-complete-task weather")), text_turn("Done.")];
    run(&scripted_agent(vec![tool], script).agent, "Ask the remote agent.")
}

/// FR-A2A11: given a fresh module scope, the suite-wide denyNetwork, a connection with effect:
/// read, and one with needsApproval: true, when @lugos/a2a is imported, connectA2a is called and
/// runs call each tool, then the import adds no globalThis key, starts no timer and calls no fetch;
/// denyNetwork records 0 attempts across connection and runs (the only fetch called is the
/// caller’s); effect: read gives a read tool and needsApproval: true makes the first tool call
/// interrupt for approval before any SendMessage
#[test]
fn import() {
    let crate_sources = sources(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"));
    assert!(!crate_sources.is_empty());
    let banned =
        ["static ", "thread::", "std::net", "tokio", "async_std", "Instant::", "SystemTime"];
    for (path, text) in &crate_sources {
        for line in text.lines().filter(|line| !line.trim_start().starts_with("//")) {
            let line = line.replace("'static", "");
            for word in banned {
                assert!(!line.contains(word), "{path} holds {word}: {line}");
            }
        }
    }

    let denial = deny_network();
    let wire =
        TestTransport::new(a2a_server(agent_card(json!({})), TckExecutor::new(), None, AGENT_URL));
    let mut options = A2aOptions::new(AGENT_URL, wire.clone());
    options.name = Some("weather".to_owned());
    options.effect = Effect::Read;
    let reading = block_on(connect_a2a(options)).expect("connected");
    assert_eq!(reading.tool.effect(), Effect::Read);
    assert_eq!(run_once(reading.tool).stop_reason, Some(StopReason::End));
    let sent = wire.requests().len();

    let mut options = A2aOptions::new(AGENT_URL, wire.clone());
    options.name = Some("weather".to_owned());
    options.needs_approval = Some(Arc::new(|_, _| true));
    let gated = block_on(connect_a2a(options)).expect("connected");
    assert_eq!(gated.tool.effect(), Effect::External);
    let asked = run_once(gated.tool);
    assert_eq!(asked.stop_reason, Some(StopReason::Interrupted));
    let approvals = asked.state.map(|state| state.approvals).unwrap_or_default();
    let requests: Vec<_> = approvals
        .iter()
        .map(|request| {
            (request.call.as_ref().map(|call| call.name.clone()), request.elicitation.clone())
        })
        .collect();
    assert_eq!(requests, [(Some("weather".to_owned()), None)]);
    // The gated connection read its card, and nothing else was sent.
    let methods: Vec<String> =
        wire.requests()[sent..].iter().map(|request| request.method.clone()).collect();
    assert_eq!(methods, ["GET"]);
    assert_eq!(denial.attempts(), []);
}
