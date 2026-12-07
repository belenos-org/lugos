// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/acceptance/managed-stores.test.ts
//!
//! FR-GOV2 to FR-GOV5 and FR-GOV7 for runs and approvals (ADR 0017, section 5): the managed memory
//! run and approval stores pass the lifecycle contracts, the plain stores still pass the existing
//! contracts, and the approval store's JSON form carries tenants, labels and times while a JSON
//! form written before M14 still loads. Stores whose state and ask slots hold JSON pass the
//! opaque-field contract (divergence D-16, closed in M18); a clock gives `u64` milliseconds, so no
//! time is negative or written in exponent form (divergence D-10).

mod support;

use futures::executor::block_on;
use lugos_core::{ApprovalRecord, Clock, ErrorCode, LugosError, SerializedRunState, StoredRun};
use lugos_hitl::{
    LifecycleShape, ListQueryShape, ManagedApprovalStoreShape, MemoryApprovalStore,
    MemoryApprovalStoreJson, MemoryRunStore, Page, PruneQueryShape, ScopeShape, SummaryShape,
    managed_memory_approval_store, managed_memory_run_store, memory_approval_store,
    memory_run_store,
};
use lugos_testing::{
    ContractCase, OpaqueStores, approval_store_contract, approval_store_lifecycle_contract,
    conversation_store_contract, fixed_clock, managed_memory_conversation_store,
    memory_conversation_store, opaque_field_contract, run_store_contract,
    run_store_lifecycle_contract,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::bridge::Bridge;
use support::from_json;

/// The names of the cases that start with `prefix`, and of those among them that fail.
fn outcomes(cases: Vec<ContractCase>, prefix: &str) -> (usize, Vec<String>) {
    let named: Vec<ContractCase> =
        cases.into_iter().filter(|case| case.name.starts_with(prefix)).collect();
    let failed = named
        .iter()
        .filter(|case| block_on(case.run()).is_err())
        .map(|case| case.name.clone())
        .collect();
    (named.len(), failed)
}

fn lifecycle() -> Vec<Vec<ContractCase>> {
    vec![
        run_store_lifecycle_contract(|clock| Bridge(managed_memory_run_store(clock))),
        approval_store_lifecycle_contract(|clock| Bridge(managed_memory_approval_store(clock))),
    ]
}

fn capability(prefix: &str) {
    for cases in lifecycle() {
        let (count, failed) = outcomes(cases, prefix);
        assert!(count > 0, "{prefix}");
        assert_eq!(failed, Vec::<String>::new());
    }
}

fn clock(time: u64) -> Arc<dyn Clock> {
    Arc::new(fixed_clock(time, 0))
}

fn run_state(run_id: &str) -> SerializedRunState {
    from_json(json!({
        "version": 1, "runId": run_id, "agent": "assistant", "messages": [], "step": 1,
        "usage": { "inputTokens": 0, "outputTokens": 0 },
        "pendingToolCalls": [], "toolResults": [], "approvals": [],
    }))
}

fn code(error: &lugos_core::BoxError) -> Option<ErrorCode> {
    error.downcast_ref::<LugosError>().map(|error| error.code)
}

/// FR-GOV2: given memoryRunStore and memoryApprovalStore with a clock, when delete is called on a
/// unit, again, and on a leased running run, then the delete cases of their lifecycle contracts
/// pass: ok then missing, nothing of the unit read by load, get, loadRun, forRun, pendingFor or
/// list, the others unchanged, the holder's write lost and acquire missing
#[test]
fn delete_cases() {
    capability("delete:");
}

/// FR-GOV3: given the managed memory stores and a clock the cases move, when prune runs with
/// before, status and limit, then the prune cases pass: ended runs by default and interrupted
/// ones on request, never running ones; approval units with a stored run and no pending request
/// answerable after the cut; at most limit per call; nothing the second time
#[test]
fn prune_cases() {
    capability("prune:");
}

/// FR-GOV4: given 25 records at distinct and equal times, 10 labelled subject u1, runs in all
/// three statuses, when list is paged, filtered, written during a traversal and given invalid
/// queries, then the list cases pass and the invalid queries reject with LugosConfigError
#[test]
fn list_cases() {
    capability("list");
    let store = managed_memory_run_store(clock(0));
    let error = block_on(store.list(&ListQueryShape::new(0), &ScopeShape::default())).unwrap_err();
    assert_eq!(code(&error), Some(ErrorCode::ConfigInvalid));
}

/// FR-GOV5: given one managed memory store of each kind and the scopes A, B, none and the empty
/// tenant, when the same ids are written under each, then the isolation cases pass and the empty
/// tenant rejects with LugosConfigError
#[test]
fn isolation_cases() {
    capability("isolation:");
    let approvals = managed_memory_approval_store(clock(0));
    let error = block_on(approvals.for_run("r", &ScopeShape::tenant(""))).unwrap_err();
    assert_eq!(code(&error), Some(ErrorCode::ConfigInvalid));
}

/// Reads of `run-1` and `req-1` and the list, under `tenant`.
async fn read(
    store: &MemoryApprovalStore,
    tenant: Option<&str>,
) -> (Option<StoredRun>, Option<ApprovalRecord>, Page) {
    let scope = tenant.map_or_else(ScopeShape::default, ScopeShape::tenant);
    (
        store.load_run("run-1", &scope).await.unwrap(),
        store.get("req-1", &scope).await.unwrap(),
        store.list(&ListQueryShape::new(10), &scope).await.unwrap(),
    )
}

/// FR-GOV6: given opaqueFieldContract and the memory run and approval stores with JsonValue
/// slots, when the contract runs, then any JSON object or string in the state slot and an array
/// in the ask slot read back deep-equal
#[test]
fn opaque_fields() {
    let cases = opaque_field_contract(
        OpaqueStores::default()
            .runs(|| Bridge(MemoryRunStore::<Value>::managed(clock(0))))
            .approvals(|| Bridge(MemoryApprovalStore::<Value, Value>::managed(clock(0)))),
    );
    assert_eq!(outcomes(cases, ""), (2, Vec::<String>::new()));
}

/// FR-GOV7: given the memory stores with and without a clock, a JSON form written at badfabc and
/// a store holding two tenants, when the existing contracts run, the fixture loads and the
/// two-tenant store goes through JSON, then every existing case passes, the fixture loads as
/// unscoped records with no labels and updatedAt 0, and the reloaded store keeps each tenant apart
#[test]
fn existing_contracts_old_json_and_tenants_through_json() {
    for cases in [
        run_store_contract(memory_run_store),
        run_store_contract(|| managed_memory_run_store(clock(7))),
        approval_store_contract(memory_approval_store),
        approval_store_contract(|| managed_memory_approval_store(clock(7))),
        conversation_store_contract(memory_conversation_store),
        conversation_store_contract(|| managed_memory_conversation_store(clock(7))),
    ] {
        assert_eq!(outcomes(cases, "").1, Vec::<String>::new());
    }

    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../typescript/packages/hitl/test/fixtures/approval-store-badfabc.json"
    );
    let old: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let json: MemoryApprovalStoreJson = from_json(old.clone());
    let unscoped = ScopeShape::default();
    let loaded = MemoryApprovalStore::managed_from_json(json.clone(), clock(7));
    block_on(async {
        let listed = loaded.list(&ListQueryShape::new(10), &unscoped).await.unwrap();
        let unit = SummaryShape {
            id: "run-1".to_owned(),
            updated_at: 0,
            labels: Default::default(),
            status: None,
        };
        assert_eq!(listed, Page { items: vec![unit], cursor: None });
        let mut ids: Vec<String> = loaded
            .for_run("run-1", &unscoped)
            .await
            .unwrap()
            .into_iter()
            .map(|r| r.request_id)
            .collect();
        ids.sort();
        assert_eq!(ids, ["req-1", "req-2"]);
        let stored = &old["runs"][0];
        let expected = StoredRun {
            state: from_json(stored["state"].clone()),
            version: stored["version"].as_u64().unwrap(),
            claimed: stored["claimed"].as_bool().unwrap(),
        };
        assert_eq!(loaded.load_run("run-1", &unscoped).await.unwrap(), Some(expected));
        let plain = MemoryApprovalStore::from_json(json.clone());
        let first: ApprovalRecord = from_json(old["records"][0].clone());
        assert_eq!(
            lugos_core::ApprovalStore::get(&plain, "req-1").await.unwrap(),
            Some(first.clone())
        );

        let store = managed_memory_approval_store(clock(7));
        for tenant in ["A", "B"] {
            let mut state: Value = old["runs"][0]["state"].clone();
            state["agent"] = json!(tenant);
            let labelled = ScopeShape::tenant(tenant).with_labels([("subject", tenant)]);
            store.save_run("run-1", from_json(state), &labelled).await.unwrap();
            let mut record = first.clone();
            record.input = Some(json!(tenant));
            store.put(record, &ScopeShape::tenant(tenant)).await.unwrap();
        }
        let text = serde_json::to_string(&store.to_json()).unwrap();
        let reloaded =
            MemoryApprovalStore::managed_from_json(serde_json::from_str(&text).unwrap(), clock(7));
        for tenant in [Some("A"), Some("B"), None] {
            assert_eq!(read(&reloaded, tenant).await, read(&store, tenant).await, "{tenant:?}");
        }
        let labels = [("subject".to_owned(), "A".to_owned())].into();
        let unit = SummaryShape { id: "run-1".to_owned(), updated_at: 7, labels, status: None };
        assert_eq!(read(&reloaded, Some("A")).await.2, Page { items: vec![unit], cursor: None });
        assert_eq!(reloaded.get("req-1", &unscoped).await.unwrap(), None);
    });
}

/// given a managed memory approval store, when its prune is called detached from the store, then
/// it deletes what it would as a method
#[test]
fn prune_called_through_its_path() {
    block_on(async {
        let store = managed_memory_approval_store(clock(100));
        let unscoped = ScopeShape::default();
        store.save_run("run-1", run_state("run-1"), &unscoped).await.unwrap();
        let prune = <MemoryApprovalStore as LifecycleShape>::prune;
        let deleted = prune(&store, &PruneQueryShape::new(200), &unscoped).await.unwrap();
        assert_eq!(deleted, ["run-1"]);
        assert_eq!(store.load_run("run-1", &unscoped).await.unwrap(), None);
    });
}
