// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The approval interop case both ways (FR-LANG32), over the reference's `approve-later` desk
//! fixture: the reference's store JSON is what a reference process wrote, and a store JSON equal to
//! it canonically is one a reference process reads back as its own. One way, the reference records
//! the interrupt, Rust answers, claims and resumes the run to its end. The other way, Rust records
//! the reference's interrupt events in an empty store and answers, and each store it leaves, and
//! the resume options it gives, are the reference's own, so the reference resumes the run from it.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, Clock, RunOptions, StopReason};
use lugos_hitl::{
    AnswerInput, MemoryApprovalStore, MemoryApprovalStoreJson, RecordOptions, ResumeReadiness,
    memory_approval_store,
};
use lugos_testing::canonical;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{Stub, agent, collect, desk, from_json, readiness_json, turn};

/// A clock that always reads the step's time.
struct At(u64);

impl Clock for At {
    fn now(&self) -> u64 {
        self.0
    }
}

/// The steps of the reference's `approve-later` desk fixture, with their call parsed.
fn steps() -> Vec<Value> {
    let path = format!(
        "{}/../../conformance/fixtures/hitl/steps/approve-later.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let fixture: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON");
    fixture["steps"].as_array().expect("steps").clone()
}

fn parsed(step: &Value, field: &str) -> Value {
    serde_json::from_str(step[field].as_str().expect("a JSON text")).expect("JSON")
}

/// The reference's store after `step`, canonically.
fn reference_store(step: &Value) -> String {
    canonical(&parsed(step, "store"))
}

fn store_of(store: &MemoryApprovalStore) -> String {
    canonical(&serde_json::to_value(store.to_json()).expect("JSON"))
}

fn answer_of(step: &Value) -> (String, AnswerInput) {
    let call = parsed(step, "call");
    (call["requestId"].as_str().expect("an id").to_owned(), from_json(call["input"].clone()))
}

/// The reference records; Rust answers sup-3 and sup-4 as the reference's steps do, claims the
/// run, and resumes it with a Rust agent: the approved save_note runs, the denied notify does not.
#[test]
fn the_reference_records_and_rust_answers_and_resumes() {
    let steps = steps();
    let recorded: MemoryApprovalStoreJson = from_json(parsed(&steps[0], "store"));
    let store = Arc::new(MemoryApprovalStore::from_json(recorded));
    for index in [3, 7] {
        let (request_id, input) = answer_of(&steps[index]);
        let now = steps[index]["now"].as_u64().expect("a time");
        block_on(desk(store.clone(), Arc::new(At(now))).answer(&request_id, input))
            .expect("answered");
        assert_eq!(store_of(&store), reference_store(&steps[index]), "step {index}");
    }
    let ready =
        block_on(desk(store.clone(), Arc::new(At(7_200))).resume_options("sup-1", Some("support")))
            .expect("read");
    assert_eq!(canonical(&readiness_json(&ready)), canonical(&parsed(&steps[10], "outcome")));
    let ResumeReadiness::Ready { resume, approvals, .. } = ready else { panic!("ready") };

    let saved = Arc::default();
    let tools = vec![
        Stub::new("save_note").recording(&saved).tool(),
        Stub::new("notify").recording(&saved).tool(),
    ];
    let done = turn(
        json!([{ "type": "text-delta", "delta": "Noted." }, { "type": "finish", "finishReason": { "unified": "stop" } }]),
    );
    let support =
        agent("support", tools, Arc::new(lugos_testing::fake_model(vec![done])), 4, "rs-");
    let events = collect(support.resume(&resume, approvals, RunOptions::default()));
    assert_eq!(support::stop_reason_of(&events), Some(StopReason::End));
    assert_eq!(support::inputs(&saved), [json!({ "text": "Refunded." })]);
    assert!(
        events.iter().any(
            |event| matches!(event, AgentEvent::RunStarted { run_id, .. } if run_id == "sup-1")
        )
    );
}

/// Rust records the reference's interrupt events in an empty store and answers them: each store
/// it leaves, and the resume options it gives the reference's agent, are the reference's own.
#[test]
fn rust_records_and_answers_and_the_reference_resumes() {
    let steps = steps();
    let store = Arc::new(memory_approval_store());
    let call = parsed(&steps[0], "call");
    let events: Vec<AgentEvent> = from_json(call["events"].clone());
    let options: RecordOptions = from_json(call["options"].clone());
    block_on(desk(store.clone(), Arc::new(At(5_000))).record(&events, &options)).expect("recorded");
    assert_eq!(store_of(&store), reference_store(&steps[0]));
    for index in [3, 7] {
        let (request_id, input) = answer_of(&steps[index]);
        let now = steps[index]["now"].as_u64().expect("a time");
        block_on(desk(store.clone(), Arc::new(At(now))).answer(&request_id, input))
            .expect("answered");
        assert_eq!(store_of(&store), reference_store(&steps[index]), "step {index}");
    }
    let ready =
        block_on(desk(store.clone(), Arc::new(At(7_200))).resume_options("sup-1", Some("support")))
            .expect("read");
    assert_eq!(canonical(&readiness_json(&ready)), canonical(&parsed(&steps[10], "outcome")));
    assert_eq!(store_of(&store), reference_store(&steps[10]));
}
