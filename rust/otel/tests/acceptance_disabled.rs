// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/disabled.test.ts
//!
//! FR-OT3 (ADR 0010, section 5): without a traced agent nothing is traced, and building a traced
//! agent has no side effect. Rust has no global tracer provider to register: the application's
//! tracer, which counts the spans that start and end, stands in for it, and the crate's sources
//! are read for what would act at a distance (a global, a thread, a timer, a socket).

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, RunOptions, StopReason};
use lugos_otel::{TraceOptions, traced_agent};
use support::{RecordingTracer, agent_over, collect, reply, tokens, tool};

/// FR-OT3: given a provider registered globally with a span processor counting onStart and an
/// exporter counting exports, unregistered in a finally, and a fresh module scope, when an agent
/// runs without tracedAgent and @lugos/otel is imported and tracedAgent built but not run, then
/// the processor counts 0 started spans and the exporter 0 exports, and the import and the call
/// add no globalThis key, start no timer and call no fetch
#[test]
fn nothing_is_traced_without_a_traced_run() {
    let tracer = RecordingTracer::default();
    let turns =
        vec![reply(&[], &[("call-1", "lookup", "{}")], tokens()), reply(&["Done."], &[], tokens())];
    let agent = agent_over::<()>("reader", "fake:model", turns, vec![tool("lookup")], 5);
    let events = collect(agent.run("Go", RunOptions::default()).expect("the run starts"));
    let last = events.last();
    assert!(matches!(last, Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. })));

    let traced = traced_agent(agent.clone(), TraceOptions::new(tracer.clone()));
    assert_eq!(traced.name(), "reader");
    // A run made but never polled starts nothing either.
    let unpolled = traced.run("Go", RunOptions::default()).expect("the run starts");
    assert!(tracer.spans().is_empty());
    assert_eq!(tracer.counts(), (0, 0));
    drop(unpolled);
    block_on(agent.run("Go", RunOptions::default()).expect("the run starts").result());
    assert_eq!(tracer.counts(), (0, 0));

    // No global, thread, timer or socket in the crate's sources.
    let mut folders = vec![std::path::PathBuf::from(format!("{}/src", env!("CARGO_MANIFEST_DIR")))];
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).expect("a source folder") {
            let path = entry.expect("an entry").path();
            if path.is_dir() {
                folders.push(path);
                continue;
            }
            let text = std::fs::read_to_string(&path).expect("a source file");
            assert!(
                !text.split_whitespace().any(|word| word == "static"),
                "{path:?} holds a static"
            );
            for name in ["thread", "spawn", "sleep", "std::net", "std::env", "std::fs"] {
                assert!(!text.contains(name), "{path:?} uses {name}");
            }
        }
    }
}
