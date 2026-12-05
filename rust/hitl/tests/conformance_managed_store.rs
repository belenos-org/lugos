// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `conformance/fixtures/hitl/steps/managed-store.json` (`target: "store"`, FR-LANG30): each step
//! starts from the store JSON the reference left at the step before, read with
//! `MemoryApprovalStore::managed_from_json` and a clock at the step's time, as a new process
//! would, calls one managed store method under the step's scope, and must give the reference's
//! outcome and leave the reference's store JSON, tenants, labels and times included, canonically.

mod support;

use futures::executor::block_on;
use lugos_core::{ApprovalWrite, Clock, RunClaim};
use lugos_hitl::{
    LifecycleShape, ListQueryShape, ManagedApprovalStoreShape, MemoryApprovalStore, ScopeShape,
};
use lugos_testing::canonical;
use serde_json::{Value, json};
use std::sync::Arc;
use support::from_json;

/// A clock that always reads the step's time.
struct At(u64);

impl Clock for At {
    fn now(&self) -> u64 {
        self.0
    }
}

fn parse(text: &Value) -> Value {
    serde_json::from_str(text.as_str().expect("a canonical text")).expect("JSON")
}

fn write_json(write: ApprovalWrite) -> Value {
    match write {
        ApprovalWrite::Ok(record) => json!({ "kind": "ok", "record": record }),
        ApprovalWrite::Conflict(record) => json!({ "kind": "conflict", "record": record }),
    }
}

fn claim_json(claim: RunClaim) -> Value {
    let run = |run: lugos_core::StoredRun| json!({ "state": run.state, "version": run.version, "claimed": run.claimed });
    match claim {
        RunClaim::Ok(stored) => json!({ "kind": "ok", "run": run(stored) }),
        RunClaim::Conflict(stored) => json!({ "kind": "conflict", "run": run(stored) }),
        RunClaim::Missing => json!({ "kind": "missing" }),
    }
}

/// Runs one store call; its outcome in the reference's JSON form.
fn call(store: &MemoryApprovalStore, call: &Value) -> Value {
    let scope: ScopeShape = call.get("scope").cloned().map(from_json).unwrap_or_default();
    let text = |key: &str| call[key].as_str().expect("a string argument").to_owned();
    let version = || call["version"].as_u64().expect("a version");
    block_on(async {
        match call["method"].as_str().expect("a method") {
            "saveRun" => {
                let state = from_json(call["state"].clone());
                store.save_run(&text("runId"), state, &scope).await.expect("saved");
                Value::Null
            }
            "put" => {
                write_json(store.put(from_json(call["record"].clone()), &scope).await.expect("put"))
            }
            "answer" => {
                let fields = &call["update"];
                let mut update =
                    lugos_core::ApprovalUpdate::new(from_json(fields["status"].clone()));
                update.answered_by = fields["answeredBy"].as_str().map(str::to_owned);
                update.answered_at = fields["answeredAt"].as_u64();
                let answered = store.answer(&text("requestId"), version(), update, &scope).await;
                answered.expect("answered").map_or(json!({ "kind": "missing" }), write_json)
            }
            "claimRun" => claim_json(
                store.claim_run(&text("runId"), version(), &scope).await.expect("claimed"),
            ),
            "pendingFor" => {
                let assignee = call["query"]["assignee"].as_str();
                json!(store.pending_for(assignee, &scope).await.expect("listed"))
            }
            "list" => {
                let query: ListQueryShape = from_json(call["query"].clone());
                json!(store.list(&query, &scope).await.expect("listed"))
            }
            other => panic!("no store method {other}"),
        }
    })
}

/// FR-LANG30: given the managed store steps of hitl/steps/managed-store.json, each from the store
/// JSON the reference left at the step before, when the Rust managed memory approval store calls
/// the step's method under its scope at its time, then each outcome and each store JSON equal the
/// reference's canonically
#[test]
fn each_managed_store_step_gives_the_reference_outcome_and_store() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/hitl/steps/managed-store.json"
    );
    let fixture: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("readable")).expect("JSON");
    assert_eq!(fixture["target"], "store");
    let steps = fixture["steps"].as_array().expect("steps");
    assert_eq!(steps.len(), 8);
    let mut before = json!({ "runs": [], "records": [] });
    for (index, step) in steps.iter().enumerate() {
        let now = step["now"].as_u64().expect("a time");
        let store =
            MemoryApprovalStore::managed_from_json(from_json(before.clone()), Arc::new(At(now)));
        let outcome = call(&store, &parse(&step["call"]));
        let at = format!("step {}", index + 1);
        assert_eq!(canonical(&outcome), step["outcome"].as_str().expect("text"), "{at}: outcome");
        let written = serde_json::to_value(store.to_json()).expect("JSON");
        assert_eq!(canonical(&written), step["store"].as_str().expect("text"), "{at}: store");
        before = parse(&step["store"]);
    }
}
