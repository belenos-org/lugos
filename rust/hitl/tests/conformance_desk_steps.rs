// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `conformance/fixtures/hitl/steps/` with `target: "desk"` (FR-LANG30): each step starts from the
//! store JSON the reference left at the step before, read with `MemoryApprovalStore::from_json` as
//! a new process would, calls one desk method at the step's time, and must give the reference's
//! outcome and leave the reference's store JSON, canonically. A step therefore runs in Rust on what
//! the reference wrote, and the reference's next step runs on what Rust writes.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, Clock};
use lugos_hitl::{AnswerInput, DeskOptions, MemoryApprovalStore, RecordOptions, create_approvals};
use lugos_testing::canonical;
use serde_json::Value;
use std::sync::Arc;
use support::{from_json, readiness_json, writes_json};

/// A clock that always reads the step's time.
struct At(u64);

impl Clock for At {
    fn now(&self) -> u64 {
        self.0
    }
}

/// The desk fixtures: file name and steps.
fn desk_fixtures() -> Vec<(String, Vec<Value>)> {
    let folder = format!("{}/../../conformance/fixtures/hitl/steps", env!("CARGO_MANIFEST_DIR"));
    let mut names: Vec<_> = std::fs::read_dir(&folder)
        .expect("the steps folder is readable")
        .map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
        .into_iter()
        .filter_map(|name| {
            let text = std::fs::read_to_string(format!("{folder}/{name}")).expect("readable");
            let fixture: Value = serde_json::from_str(&text).expect("JSON");
            let steps = fixture["steps"].as_array().cloned().expect("steps");
            (fixture["target"] == "desk").then_some((name, steps))
        })
        .collect()
}

fn parse(text: &Value) -> Value {
    serde_json::from_str(text.as_str().expect("a canonical text")).expect("JSON")
}

/// Runs one desk call on `store` at `now`; its outcome in the reference's JSON form.
fn call(store: &Arc<MemoryApprovalStore>, now: u64, call: &Value) -> Value {
    let desk =
        create_approvals(DeskOptions::new(store.clone(), Arc::new(At(now)))).expect("a valid desk");
    let text = |key: &str| call[key].as_str().expect("a string argument").to_owned();
    block_on(async {
        match call["method"].as_str().expect("a method") {
            "record" => {
                let events: Vec<AgentEvent> = from_json(call["events"].clone());
                let options: RecordOptions = from_json(call["options"].clone());
                writes_json(&desk.record(&events, &options).await.expect("recorded"))
            }
            "answer" => {
                let input: AnswerInput = from_json(call["input"].clone());
                let outcome = desk.answer(&text("requestId"), input).await.expect("answered");
                serde_json::to_value(outcome).expect("JSON")
            }
            "get" => serde_json::to_value(desk.get(&text("requestId")).await.expect("read"))
                .expect("JSON"),
            "queue" => {
                let assignee = call["query"]["assignee"].as_str().expect("an assignee");
                serde_json::to_value(desk.queue(assignee).await.expect("queued")).expect("JSON")
            }
            "resumeOptions" => {
                let agent = call["options"]["agent"].as_str();
                readiness_json(&desk.resume_options(&text("runId"), agent).await.expect("read"))
            }
            "release" => {
                let version = call["version"].as_u64().expect("a version");
                desk.release(&text("runId"), version).await.expect("released");
                Value::Null
            }
            "runAgent" => serde_json::to_value(desk.run_agent(&text("runId")).await.expect("read"))
                .expect("JSON"),
            other => panic!("no desk method {other}"),
        }
    })
}

/// FR-LANG32: given the desk steps of hitl/steps (approve-later, ask, expire), each from the store
/// JSON the reference left at the step before, when the Rust desk calls the step's method at its
/// time, then each outcome and each store JSON equal the reference's canonically
#[test]
fn each_desk_step_gives_the_reference_outcome_and_store() {
    let fixtures = desk_fixtures();
    let names: Vec<_> = fixtures.iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names, ["approve-later.json", "ask.json", "expire.json"]);
    for (name, steps) in fixtures {
        let mut before: Value = serde_json::json!({ "runs": [], "records": [] });
        for (index, step) in steps.iter().enumerate() {
            let store = Arc::new(MemoryApprovalStore::from_json(from_json(before.clone())));
            let now = step["now"].as_u64().expect("a time");
            let outcome = call(&store, now, &parse(&step["call"]));
            let at = format!("{name} step {}", index + 1);
            assert_eq!(
                canonical(&outcome),
                step["outcome"].as_str().expect("text"),
                "{at}: outcome"
            );
            let written = serde_json::to_value(store.to_json()).expect("JSON");
            assert_eq!(canonical(&written), step["store"].as_str().expect("text"), "{at}: store");
            before = parse(&step["store"]);
        }
    }
}
