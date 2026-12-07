// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/usage/keep-runs-and-approvals-per-tenant.test.ts
//!
//! Task: keep the runs and approvals of several tenants in one process, delete or prune them, and
//! list what is stored. `managed_memory_run_store(clock)` and `managed_memory_approval_store(clock)`
//! give the managed stores: the same store port, plus `delete`, `prune` and `list`, and a scope
//! `{ tenant, labels }` on every method of `ManagedRunStoreShape` and
//! `ManagedApprovalStoreShape`. Your durable store runs the same lifecycle contracts from
//! `lugos-testing` as the memory stores do below (through the shapes of `lugos-testing`, which
//! have the same JSON forms). A store whose state and ask slots are `serde_json::Value`
//! (`MemoryRunStore::<Value>::managed(clock)`, `MemoryApprovalStore::<Value, Value>::managed(clock)`)
//! keeps any JSON there, which `opaque_field_contract` checks: such a store can hold what an
//! encrypting wrapper seals.

mod support;

use futures::executor::block_on;
use lugos_core::SerializedRunState;
use lugos_hitl::{
    ApprovalRecordEntry, Deleted, LabelsShape, LifecycleShape, ListQueryShape,
    ManagedApprovalStoreShape, ManagedRunStoreShape, MemoryApprovalStore, MemoryRunStore, Page,
    PruneQueryShape, ScopeShape, StoredRunEntry, SummaryShape, managed_memory_approval_store,
    managed_memory_run_store,
};
use lugos_testing::{
    ContractCase, ManagedApprovalStoreShape as ContractApprovalShape,
    ManagedRunStoreShape as ContractRunShape, OpaqueStores, approval_store_lifecycle_contract,
    opaque_field_contract, run_store_lifecycle_contract,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use support::bridge::Bridge;
use support::from_json;

fn runs() -> Vec<ContractCase> {
    run_store_lifecycle_contract(|clock| Bridge(managed_memory_run_store(clock)))
}

fn approvals() -> Vec<ContractCase> {
    approval_store_lifecycle_contract(|clock| Bridge(managed_memory_approval_store(clock)))
}

fn opaque() -> Vec<ContractCase> {
    let clock = || -> Arc<dyn lugos_core::Clock> { Arc::new(lugos_testing::fixed_clock(0, 0)) };
    opaque_field_contract(
        OpaqueStores::default()
            .runs(move || Bridge(MemoryRunStore::<Value>::managed(clock())))
            .approvals(move || Bridge(MemoryApprovalStore::<Value, Value>::managed(clock()))),
    )
}

fn passes(cases: &[ContractCase], name: &str) {
    let case = cases.iter().find(|case| case.name == name).expect("the case exists");
    assert_eq!(block_on(case.run()), Ok(()));
}

fn run_passes(name: &str) {
    passes(&runs(), name);
}

fn approval_passes(name: &str) {
    passes(&approvals(), name);
}

/// it(name, run)
#[test]
fn every_case_registered_as_a_test_passes() {
    // Each case is registered as a test of its own below; here, every case the contracts list.
    let cases: Vec<ContractCase> = runs().into_iter().chain(approvals()).chain(opaque()).collect();
    assert_eq!(cases.len(), 25);
    let failed: Vec<&str> = cases
        .iter()
        .filter(|case| block_on(case.run()).is_err())
        .map(|case| case.name.as_str())
        .collect();
    assert_eq!(failed, Vec::<&str>::new());
}

/// delete: gives ok, then missing; no method reads or lists the deleted unit, and the others are
/// unchanged
#[test]
fn run_delete() {
    run_passes(
        "delete: gives ok, then missing; no method reads or lists the deleted unit, and the others are unchanged",
    );
}

/// prune: deletes the units last written before `before` and returns their ids; a second identical
/// prune deletes nothing
#[test]
fn run_prune() {
    run_passes(
        "prune: deletes the units last written before `before` and returns their ids; a second identical prune deletes nothing",
    );
}

/// prune: `limit` bounds the units one prune deletes
#[test]
fn run_prune_limit() {
    run_passes("prune: `limit` bounds the units one prune deletes");
}

/// list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last page
/// without a cursor, and each summary only id, updatedAt, labels and a run status
#[test]
fn run_list_pages() {
    run_passes(
        "list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last page without a cursor, and each summary only id, updatedAt, labels and a run status",
    );
}

/// list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the
/// matching units
#[test]
fn run_list_filters() {
    run_passes(
        "list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the matching units",
    );
}

/// list: a unit written during a traversal is returned at least once, and every other exactly once
#[test]
fn run_list_traversal() {
    run_passes(
        "list: a unit written during a traversal is returned at least once, and every other exactly once",
    );
}

/// list and prune: an invalid limit, cursor or time rejects and changes nothing
#[test]
fn run_list_and_prune_invalid() {
    run_passes("list and prune: an invalid limit, cursor or time rejects and changes nothing");
}

/// isolation: the same id under tenants A, B and none names three units, and every read under one
/// tenant returns only its own
#[test]
fn run_isolation_reads() {
    run_passes(
        "isolation: the same id under tenants A, B and none names three units, and every read under one tenant returns only its own",
    );
}

/// isolation: list, prune and delete under tenant A see and change only its units, and an unscoped
/// list returns only the unscoped units
#[test]
fn run_isolation_lifecycle() {
    run_passes(
        "isolation: list, prune and delete under tenant A see and change only its units, and an unscoped list returns only the unscoped units",
    );
}

/// isolation: the empty tenant rejects
#[test]
fn run_isolation_empty_tenant() {
    run_passes("isolation: the empty tenant rejects");
}

/// delete: a run deleted under a live lease gives ok; its holder's write then gives lost, and
/// acquire gives missing
#[test]
fn run_delete_leased() {
    run_passes(
        "delete: a run deleted under a live lease gives ok; its holder's write then gives lost, and acquire gives missing",
    );
}

/// prune: deletes only records whose status is in `status` (default ended), never a running one
#[test]
fn run_prune_status() {
    run_passes(
        "prune: deletes only records whose status is in `status` (default ended), never a running one",
    );
}

/// delete: gives ok, then missing; no method reads or lists the deleted unit, and the others are
/// unchanged
#[test]
fn approval_delete() {
    approval_passes(
        "delete: gives ok, then missing; no method reads or lists the deleted unit, and the others are unchanged",
    );
}

/// prune: deletes the units last written before `before` and returns their ids; a second identical
/// prune deletes nothing
#[test]
fn approval_prune() {
    approval_passes(
        "prune: deletes the units last written before `before` and returns their ids; a second identical prune deletes nothing",
    );
}

/// prune: `limit` bounds the units one prune deletes
#[test]
fn approval_prune_limit() {
    approval_passes("prune: `limit` bounds the units one prune deletes");
}

/// list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last page
/// without a cursor, and each summary only id, updatedAt, labels and a run status
#[test]
fn approval_list_pages() {
    approval_passes(
        "list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last page without a cursor, and each summary only id, updatedAt, labels and a run status",
    );
}

/// list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the
/// matching units
#[test]
fn approval_list_filters() {
    approval_passes(
        "list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the matching units",
    );
}

/// list: a unit written during a traversal is returned at least once, and every other exactly once
#[test]
fn approval_list_traversal() {
    approval_passes(
        "list: a unit written during a traversal is returned at least once, and every other exactly once",
    );
}

/// list and prune: an invalid limit, cursor or time rejects and changes nothing
#[test]
fn approval_list_and_prune_invalid() {
    approval_passes("list and prune: an invalid limit, cursor or time rejects and changes nothing");
}

/// isolation: the same id under tenants A, B and none names three units, and every read under one
/// tenant returns only its own
#[test]
fn approval_isolation_reads() {
    approval_passes(
        "isolation: the same id under tenants A, B and none names three units, and every read under one tenant returns only its own",
    );
}

/// isolation: list, prune and delete under tenant A see and change only its units, and an unscoped
/// list returns only the unscoped units
#[test]
fn approval_isolation_lifecycle() {
    approval_passes(
        "isolation: list, prune and delete under tenant A see and change only its units, and an unscoped list returns only the unscoped units",
    );
}

/// isolation: the empty tenant rejects
#[test]
fn approval_isolation_empty_tenant() {
    approval_passes("isolation: the empty tenant rejects");
}

/// prune: a unit goes only when it holds a stored run and no pending request still answerable at
/// `before`
#[test]
fn approval_prune_answerable() {
    approval_passes(
        "prune: a unit goes only when it holds a stored run and no pending request still answerable at `before`",
    );
}

/// opaque fields: a run store keeps any JSON in its state slot, through create, write and load
#[test]
fn opaque_run_state() {
    passes(
        &opaque(),
        "opaque fields: a run store keeps any JSON in its state slot, through create, write and load",
    );
}

/// opaque fields: an approval store keeps any JSON in its state and ask slots, through saveRun,
/// loadRun, claimRun, put, get and answer
#[test]
fn opaque_approval_slots() {
    passes(
        &opaque(),
        "opaque fields: an approval store keeps any JSON in its state and ask slots, through saveRun, loadRun, claimRun, put, get and answer",
    );
}

/// A clock the test moves.
struct Now(AtomicU64);

impl lugos_core::Clock for Now {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

/// given two tenants saving the same run id, when one deletes it and the other lists, then only
/// the deleter lost it and the labels survive a restart
#[test]
fn two_tenants_delete_list_and_restart() {
    block_on(async {
        let clock = Arc::new(Now(AtomicU64::new(1000)));
        let store: MemoryApprovalStore = managed_memory_approval_store(clock.clone());
        let acme = ScopeShape::tenant("acme").with_labels([("team", "support")]);
        let globex = ScopeShape::tenant("globex");
        // A run state as the desk saves it; any serialized state works the same.
        let state: SerializedRunState = from_json(json!({
            "version": 1, "runId": "run-1", "agent": "support",
            "messages": [{ "role": "user", "content": [{ "type": "text", "text": "Refund order 42" }] }],
            "step": 1, "usage": { "inputTokens": 1, "outputTokens": 0 },
            "pendingToolCalls": [], "toolResults": [], "approvals": [],
        }));
        store.save_run("run-1", state.clone(), &acme).await.unwrap();
        clock.0.store(2000, Ordering::SeqCst);
        store.save_run("run-1", state.clone(), &globex).await.unwrap();

        assert_eq!(store.delete("run-1", &acme).await.unwrap(), Deleted::Ok);
        assert_eq!(store.load_run("run-1", &acme).await.unwrap(), None);
        let query = ListQueryShape::new(10);
        let page: Page = store.list(&query, &globex).await.unwrap();
        let listed: Vec<(String, u64)> =
            page.items.into_iter().map(|item| (item.id, item.updated_at)).collect();
        assert_eq!(listed, [("run-1".to_owned(), 2000)]);

        // The JSON form keeps each unit's tenant, labels and last write; `managed_from_json`
        // restores the managed store.
        clock.0.store(3000, Ordering::SeqCst);
        store.save_run("run-2", state, &acme).await.unwrap();
        let json = store.to_json();
        let runs: &[StoredRunEntry] = &json.runs;
        let saved: Vec<(&str, Option<&str>, Option<u64>)> = runs
            .iter()
            .map(|entry| (entry.run_id.as_str(), entry.tenant.as_deref(), entry.updated_at))
            .collect();
        assert_eq!(
            saved,
            [("run-1", Some("globex"), Some(2000)), ("run-2", Some("acme"), Some(3000))]
        );
        let records: &[ApprovalRecordEntry] = &json.records;
        assert!(records.is_empty());
        let text = serde_json::to_string(&json).unwrap();
        let restored = MemoryApprovalStore::managed_from_json(
            serde_json::from_str(&text).unwrap(),
            clock.clone(),
        );
        let labels: LabelsShape = [("team".to_owned(), "support".to_owned())].into();
        let mut query = ListQueryShape::new(10);
        query.labels = labels;
        let summaries: Vec<SummaryShape> = restored.list(&query, &acme).await.unwrap().items;
        let ids: Vec<&str> = summaries.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, ["run-2"]);
        let prune = PruneQueryShape::new(2500);
        assert_eq!(restored.prune(&prune, &globex).await.unwrap(), ["run-1"]);

        // The runs side: a managed run store keeps a record per tenant, with the same lifecycle.
        let runs = managed_memory_run_store(clock);
        let lifecycle: &dyn LifecycleShape = &runs;
        let _: &dyn ManagedRunStoreShape = &runs;
        let _: &dyn ManagedApprovalStoreShape = &restored;
        // The hitl shapes and the contracts' shapes describe the same stores, with the same JSON
        // forms: a bridge that crosses scopes, queries and pages through JSON runs the contracts.
        let _: &dyn ContractRunShape =
            &Bridge(managed_memory_run_store(Arc::new(Now(AtomicU64::new(0)))));
        let _: &dyn ContractApprovalShape = &Bridge(restored);
        assert_eq!(lifecycle.list(&ListQueryShape::new(10), &acme).await.unwrap().items, []);
        assert_eq!(ManagedRunStoreShape::load(&runs, "run-1", &acme).await.unwrap(), None);
    });
}
