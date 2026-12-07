// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Task: keep what an encrypting wrapper seals in a managed store. The managed shapes are generic
//! over their state slot and, for approvals, their ask slot: `ManagedRunStoreShape` is
//! `ManagedRunStoreShape<SerializedRunState>`, and `ManagedRunStoreShape<Value>` takes and gives
//! `RunRecordOf<Value>`, `RunWriteOf<Value>` and `AcquiredOf<Value>`, whose slot holds any JSON:
//! an envelope object or envelope text. `MemoryRunStore::<Value>::managed(clock)` and
//! `MemoryApprovalStore::<Value, Value>::managed(clock)` are such stores; your database adapter
//! implements the same shapes, and `lugos-testing`'s `opaque_field_contract` checks it.

mod support;

use futures::executor::block_on;
use lugos_core::{ApprovalStatus, ApprovalUpdate, Created, Lease, RecordLease, Written};
use lugos_hitl::{
    AcquiredOf, ApprovalRecordOf, ApprovalWriteOf, AskSlot, ManagedApprovalStoreShape,
    ManagedRunStoreShape, MemoryApprovalStore, MemoryRunStore, RunClaimOf, RunRecordOf, RunWriteOf,
    ScopeShape, StateSlot, StoredRunOf,
};
use lugos_testing::fixed_clock;
use serde_json::{Value, json};
use std::sync::Arc;
use support::from_json;

/// The tenant's approval store, whatever its slots hold.
fn approvals_of<S: StateSlot, A: AskSlot>(
    store: &impl ManagedApprovalStoreShape<S, A>,
) -> &impl ManagedApprovalStoreShape<S, A> {
    store
}

/// given managed memory stores whose state and ask slots hold JSON, when a run, a stored run and
/// an approval record are written with an envelope in their slots, then each reads back with the
/// same JSON
#[test]
fn keep_sealed_json_in_a_store() {
    let (clock, tenant) = (Arc::new(fixed_clock(1_000, 0)), ScopeShape::tenant("acme"));
    let envelope = json!({ "v": 1, "kid": "k1", "iv": "aaaa", "ct": "bbbb" });

    let runs = MemoryRunStore::<Value>::managed(clock.clone());
    let record: RunRecordOf<Value> = from_json(json!({
        "runId": "run-1", "state": envelope, "status": "running", "version": 0, "journal": [],
    }));
    assert_eq!(block_on(runs.create(record, &tenant)).unwrap(), Created::Ok);
    let lease = RecordLease { owner: "worker".to_owned(), expires_at: 60_000 };
    let Ok(AcquiredOf::Ok(acquired)) = block_on(runs.acquire("run-1", 0, lease, 1_000, &tenant))
    else {
        panic!("the run was not acquired")
    };
    assert_eq!(acquired.state, envelope);
    let mut write = RunWriteOf::default();
    (write.state, write.expires_at) = (Some(json!("sealed text")), Some(60_000));
    let fence = Lease { owner: "worker".to_owned(), version: 1, expires_at: 60_000 };
    assert_eq!(block_on(runs.write("run-1", fence, write, &tenant)).unwrap(), Written::Ok);
    let loaded = block_on(runs.load("run-1", &tenant)).unwrap().map(|record| record.state);
    assert_eq!(loaded, Some(json!("sealed text")));

    let store = MemoryApprovalStore::<Value, Value>::managed(clock);
    let approvals = approvals_of(&store);
    block_on(approvals.save_run("run-1", envelope.clone(), &tenant)).unwrap();
    let claimed = block_on(approvals.claim_run("run-1", 1, &tenant)).unwrap();
    let RunClaimOf::Ok(StoredRunOf { state, claimed: true, .. }) = claimed else {
        panic!("the run was not claimed")
    };
    assert_eq!(state, envelope);
    let request: ApprovalRecordOf<Value> = from_json(json!({
        "requestId": "req-1", "runId": "run-1", "assignees": ["ana"], "createdAt": 1_000,
        "expiresAt": 61_000, "status": "pending", "version": 0, "elicitation": "sealed question",
    }));
    let put = block_on(approvals.put(request, &tenant)).unwrap();
    assert!(matches!(put, ApprovalWriteOf::Ok(_)));
    let update = ApprovalUpdate::new(ApprovalStatus::Approved);
    let answered = block_on(approvals.answer("req-1", 0, update, &tenant)).unwrap();
    let Some(ApprovalWriteOf::Ok(answered)) = answered else { panic!("not answered") };
    assert_eq!(answered.elicitation, Some(json!("sealed question")));
    assert_eq!(answered.record.status, ApprovalStatus::Approved);
}
