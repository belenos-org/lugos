// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/run-handle.test.ts
//!
//! The run handle. A Rust `RunHandle` is one value: `result` takes it by value, so iterating it
//! again, or after `result`, does not compile, where the reference throws `run_consumed` at run
//! time. The test keeps what a Rust caller can do: `result` alone, and `result` after iterating,
//! which returns the result of the same events.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{AgentEvent, Budget, RunHandle, RunOptions, StopReason, define_agent};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{ScriptedModel, settings, text};

fn new_run() -> RunHandle {
    let model = Arc::new(ScriptedModel::new(vec![text(&["ok"])]));
    define_agent(model, Budget::new(1), settings::<()>("echo"))
        .expect("a valid agent")
        .run("ping", RunOptions::default())
        .expect("the run starts")
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-C3: given a run handle, when only result is awaited, it is iterated twice, or it is iterated
/// after result drained it, then result resolves without iteration and the second and the late
/// iteration throw
#[test]
fn result_alone_and_after_iteration() {
    let result = block_on(new_run().result());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("ok")));

    let mut twice = new_run();
    let events: Vec<AgentEvent> = block_on(twice.by_ref().collect());
    assert_eq!(events.len(), 5);
    // A second iteration of the same handle yields nothing more: the stream has ended.
    assert_eq!(block_on(twice.next()), None);
    assert_eq!(block_on(twice.result()).output, Some(json!("ok")));

    // The events are the code fixture's (FR-LANG21); its last line, the run_consumed error of a
    // second iteration, has no Rust counterpart (see the module documentation).
    let expected = fixture("run-handle/iterated-twice.jsonl");
    let lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    assert_eq!(lines, expected[..expected.len() - 1]);
    assert_eq!(expected.last().map(|line| &line["thrown"]["code"]), Some(&json!("run_consumed")));
}
