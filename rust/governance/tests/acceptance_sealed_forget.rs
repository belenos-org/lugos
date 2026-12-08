// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Erasure by subject over sealed stores (ADR 0017, sections 3, 4 and 7; ADR 0021, section 5):
//! `forget` over `encrypted` memory stores of each kind deletes one subject of one tenant and
//! leaves the other subject of that tenant, and the same subject in another tenant, as they were,
//! sealed records included. The same run and conversation ids live in both tenants, so a deletion
//! that loses its tenant shows.

mod support;

use futures::executor::block_on;
use lugos_governance::{
    EncryptOptions, ForgetStores, Forgotten, ManagedConversationStoreShape, encrypted, forget,
    scoped,
};
use lugos_hitl::{
    LifecycleShape, ManagedApprovalStoreShape, ManagedRunStoreShape, MemoryApprovalStore,
    MemoryRunStore, ScopeShape,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use support::keys::{Ring, is_envelope};
use support::{
    MovableClock, RunWorld, approved_run, conversations, from_json, listed_with, subject,
};

/// Given encrypted memory stores of each kind and, through views of each, an approved durable run
/// with its exchange for subjects u1 and u2 in tenant A and for u1 in tenant B, under the same run
/// and conversation ids in both tenants, when forget runs for u1 in tenant A, then every record of
/// u1 in A is gone, the ids are returned per kind, and the records of u2 in A and of u1 in B,
/// sealed and opened, are unchanged
#[test]
fn forget_over_sealed_stores_keeps_other_tenants_and_subjects() {
    let clock = MovableClock::new(1_000);
    let options = EncryptOptions::new(Ring::one());
    let inner_runs = Arc::new(MemoryRunStore::<Value>::managed(clock.clone()));
    let inner_approvals = Arc::new(MemoryApprovalStore::<Value, Value>::managed(clock.clone()));
    let inner_talks = conversations(clock.clone());
    let runs = Arc::new(encrypted(
        inner_runs.clone() as Arc<dyn ManagedRunStoreShape<Value>>,
        options.clone(),
    ));
    let approvals = Arc::new(encrypted(
        inner_approvals.clone() as Arc<dyn ManagedApprovalStoreShape<Value, Value>>,
        options.clone(),
    ));
    let talks =
        Arc::new(encrypted(inner_talks.clone() as Arc<dyn ManagedConversationStoreShape>, options));

    let mut run_ids = BTreeMap::new();
    for (tenant, who) in [("A", "u1"), ("A", "u2"), ("B", "u1")] {
        let scope = subject(tenant, who);
        let world = RunWorld {
            runs: Arc::new(scoped(runs.clone() as Arc<dyn ManagedRunStoreShape>, scope.clone())),
            approvals: Arc::new(scoped(
                approvals.clone() as Arc<dyn ManagedApprovalStoreShape>,
                scope.clone(),
            )),
            conversations: Arc::new(scoped(
                talks.clone() as Arc<dyn ManagedConversationStoreShape>,
                scope,
            )),
            clock: clock.clone(),
        };
        let (run_id, result) = approved_run(&world, &format!("{who}-"), &format!("c-{who}"));
        assert_eq!(json!(result.stop_reason), json!("end"), "{tenant}/{who}");
        run_ids.insert((tenant, who), run_id);
    }
    assert_eq!(run_ids[&("A", "u1")], run_ids[&("B", "u1")], "the same run id in both tenants");

    let sealed: [Arc<dyn LifecycleShape>; 3] = [runs.clone(), approvals.clone(), talks.clone()];
    let inner: [Arc<dyn LifecycleShape>; 3] =
        [inner_runs.clone(), inner_approvals.clone(), inner_talks.clone()];
    // Everything of a tenant's subject: its summaries in the sealed and inner stores, its sealed
    // records as the inner stores hold them, and the same records opened.
    let records = |tenant: &str, who: &str| -> Value {
        let (scope, run_id) = (ScopeShape::tenant(tenant), run_ids[&(tenant, who)].as_str());
        let conversation = format!("c-{who}");
        let summaries: Vec<Value> = sealed
            .iter()
            .chain(&inner)
            .map(|store| json!(listed_with(&**store, &scope, &[("subject", who)])))
            .collect();
        block_on(async {
            let raw = json!([
                ManagedRunStoreShape::<Value>::load(&*inner_runs, run_id, &scope).await?,
                ManagedApprovalStoreShape::<Value, Value>::for_run(
                    &*inner_approvals,
                    run_id,
                    &scope,
                )
                .await?,
                ManagedConversationStoreShape::load(&*inner_talks, &conversation, 10, &scope)
                    .await?,
            ]);
            let opened = json!([
                ManagedRunStoreShape::<lugos_core::SerializedRunState>::load(
                    &*runs, run_id, &scope
                )
                .await?,
                ManagedApprovalStoreShape::<lugos_core::SerializedRunState>::for_run(
                    &*approvals,
                    run_id,
                    &scope,
                )
                .await?,
                ManagedConversationStoreShape::load(&*talks, &conversation, 10, &scope).await?,
            ]);
            Ok::<Value, lugos_core::BoxError>(json!({
                "summaries": summaries, "raw": raw, "opened": opened,
            }))
        })
        .expect("read")
    };
    let others = || [records("A", "u2"), records("B", "u1")];
    let before = others();
    for record in &before {
        assert!(
            record["summaries"].as_array().expect("lists").iter().all(|found| found != &json!([]))
        );
        assert!(is_envelope(&record["raw"][0]["state"]), "{}", record["raw"][0]);
        assert!(!record["opened"][0].is_null() && record["opened"][2] != json!([]));
    }

    let mut stores = ForgetStores::default();
    stores.runs = Some(sealed[0].clone());
    stores.approvals = Some(sealed[1].clone());
    stores.conversations = Some(sealed[2].clone());
    let labels = BTreeMap::from([("subject".to_owned(), "u1".to_owned())]);
    let forgotten = block_on(forget(&stores, &labels, &ScopeShape::tenant("A"))).expect("forgot");

    let run_id = &run_ids[&("A", "u1")];
    let expected: Forgotten = from_json(json!({
        "runs": [run_id], "approvals": [run_id], "conversations": ["c-u1"],
    }));
    assert_eq!(forgotten, expected);
    let gone = records("A", "u1");
    for summaries in gone["summaries"].as_array().expect("lists") {
        assert_eq!(summaries, &json!([]), "a summary of u1 in A is left");
    }
    assert_eq!(gone["raw"], json!([null, [], []]), "a sealed record of u1 in A is left");
    assert_eq!(others(), before, "another tenant or subject changed");
}
