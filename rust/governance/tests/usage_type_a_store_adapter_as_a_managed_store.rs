// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/usage/type-a-store-adapter-as-a-managed-store.test.ts
//!
//! Task: give your own database adapter the lifecycle methods of a managed store, so that it
//! deletes, prunes and lists its records under a tenant scope, and sweep and list it page by
//! page. The managed store traits are `lugos-hitl`'s `ManagedRunStoreShape` and
//! `ManagedApprovalStoreShape` and this crate's `ManagedConversationStoreShape`, each over
//! `LifecycleShape`. The record shapes are generic over their slots (`RunRecordOf`,
//! `ApprovalRecordOf` and their kin): with `serde_json::Value` slots an adapter keeps any JSON
//! there, which is what an encrypting wrapper needs. A Rust type test is a trait bound or a type
//! the compiler checks (divergence D-40).

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::BoxError;
use lugos_core::{
    ApprovalRecord, ApprovalStore, ConversationStore, Elicitation, RunStore, SerializedRunState,
};
use lugos_governance::{ManagedConversationStoreShape, scoped};
use lugos_hitl::{
    ApprovalRecordOf, ApprovalWriteOf, Deleted, LabelsShape, LifecycleShape, ListQueryShape,
    ManagedApprovalStoreShape, ManagedRunStoreShape, Page, PruneQueryShape, RunClaimOf,
    RunRecordOf, RunWriteOf, ScopeShape, StoredRunOf, SummaryShape, managed_memory_approval_store,
    managed_memory_run_store,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::Mutex;

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

/// Deletes every record last written before `before`, one page of 100 at a time.
async fn sweep(
    store: &dyn LifecycleShape,
    before: u64,
    scope: &ScopeShape,
) -> Result<Vec<String>, BoxError> {
    let mut deleted = Vec::new();
    let mut query = PruneQueryShape::new(before);
    query.limit = Some(100);
    loop {
        let page = store.prune(&query, scope).await?;
        let short = page.len() < 100;
        deleted.extend(page);
        if short {
            return Ok(deleted);
        }
    }
}

/// Every summary a list returns, page after page.
async fn list_all(
    store: &dyn LifecycleShape,
    filters: ListQueryShape,
    scope: &ScopeShape,
) -> Result<Vec<SummaryShape>, BoxError> {
    let mut query = filters;
    query.limit = 2;
    query.cursor = None;
    let mut items = Vec::new();
    loop {
        let page = store.list(&query, scope).await?;
        items.extend(page.items);
        match page.cursor {
            Some(cursor) => query.cursor = Some(cursor),
            None => return Ok(items),
        }
    }
}

/// A stand-in for your adapter's lifecycle methods: ids and the time each was written.
struct Records(Mutex<Vec<(String, u64)>>);

impl LifecycleShape for Records {
    fn delete<'a>(&'a self, id: &'a str, _: &'a ScopeShape) -> Out<'a, Deleted> {
        let mut records = self.0.lock().expect("unpoisoned");
        let before = records.len();
        records.retain(|(held, _)| held != id);
        let deleted = if records.len() < before { Deleted::Ok } else { Deleted::Missing };
        future::ready(Ok(deleted)).boxed()
    }

    fn prune<'a>(&'a self, query: &'a PruneQueryShape, _: &'a ScopeShape) -> Out<'a, Vec<String>> {
        let mut records = self.0.lock().expect("unpoisoned");
        let deleted: Vec<String> = records
            .iter()
            .filter(|(_, at)| *at < query.before)
            .take(query.limit.unwrap_or(1_000))
            .map(|(id, _)| id.clone())
            .collect();
        records.retain(|(id, _)| !deleted.contains(id));
        future::ready(Ok(deleted)).boxed()
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape, _: &'a ScopeShape) -> Out<'a, Page> {
        let records = self.0.lock().expect("unpoisoned");
        let start = query
            .cursor
            .as_ref()
            .and_then(|cursor| records.iter().position(|(id, _)| id == cursor))
            .map_or(0, |index| index + 1);
        let items: Vec<serde_json::Value> = records
            .iter()
            .skip(start)
            .take(query.limit)
            .map(|(id, at)| json!({ "id": id, "updatedAt": at, "labels": {} }))
            .collect();
        let cursor = (start + query.limit < records.len())
            .then(|| items.last().map(|item| item["id"].clone()))
            .flatten();
        let page = serde_json::from_value(json!({ "items": items, "cursor": cursor }));
        future::ready(page.map_err(BoxError::from)).boxed()
    }
}

/// Compiles only when `T` is `U`.
fn same_type<T, U: Same<T>>() {}
trait Same<T> {}
impl<T> Same<T> for T {}

/// Compiles only when the store goes where a core store goes.
fn run_port(_: &dyn RunStore) {}
fn approval_port(_: &dyn ApprovalStore) {}
fn conversation_port(_: &dyn ConversationStore) {}

/// given the managed store types, when an adapter is typed with them, then it is assignable to its
/// core port, and its generic slots hold sealed JSON
#[test]
fn typed_with_the_managed_store_types() {
    let clock: Arc<dyn lugos_core::Clock> = Arc::new(lugos_testing::fixed_clock(0, 0));
    let runs: Arc<dyn ManagedRunStoreShape> = Arc::new(managed_memory_run_store(clock.clone()));
    let approvals: Arc<dyn ManagedApprovalStoreShape> =
        Arc::new(managed_memory_approval_store(clock.clone()));
    let conversations: Arc<dyn ManagedConversationStoreShape> = support::conversations(clock);
    run_port(&scoped(runs, ScopeShape::default()));
    approval_port(&scoped(approvals, ScopeShape::default()));
    conversation_port(&scoped(conversations, ScopeShape::default()));

    // With `Value` slots an adapter keeps any JSON there: what an encrypting wrapper needs.
    let record: RunRecordOf<Value> = serde_json::from_value(json!({
        "runId": "r", "state": { "v": 1, "kid": "k", "iv": "aaaa", "ct": "bbbb" },
        "status": "running", "version": 0, "journal": [],
    }))
    .unwrap();
    let state: Value = record.state;
    assert_eq!(state["kid"], "k");
    let write: RunWriteOf<Value> = RunWriteOf::default();
    let _: Option<Value> = write.state;
    same_type::<<SerializedRunState as lugos_hitl::StateSlot>::Stored, lugos_core::StoredRun>();
    let stored = StoredRunOf { state: json!("sealed"), version: 1, claimed: false };
    assert!(matches!(RunClaimOf::Ok(stored), RunClaimOf::Ok(StoredRunOf { claimed: false, .. })));
    same_type::<<Elicitation as lugos_hitl::AskSlot>::Record, ApprovalRecord>();
    let record: ApprovalRecordOf<Value> = support::from_json(json!({
        "requestId": "q", "runId": "r", "assignees": [], "createdAt": 0, "expiresAt": 1,
        "status": "pending", "version": 0, "elicitation": "sealed",
    }));
    let ApprovalWriteOf::Ok(written) = ApprovalWriteOf::Ok(record) else { unreachable!() };
    let ask: Option<Value> = written.elicitation;
    assert_eq!(ask, Some(json!("sealed")));
    let labels: LabelsShape = ScopeShape::tenant("A").with_labels([("subject", "u1")]).labels;
    assert_eq!(labels.get("subject").map(String::as_str), Some("u1"));
}

/// given a store of five ended records, when the caller sweeps and lists it, then prune is
/// called until a page comes back short and list follows the cursor to the end
#[test]
fn sweep_and_list_page_by_page() {
    let records =
        ["a", "b", "c", "d", "e"].iter().zip(0..).map(|(id, at)| ((*id).to_owned(), at * 10));
    let store = Records(Mutex::new(records.collect()));
    let ids = |items: Vec<SummaryShape>| items.into_iter().map(|item| item.id).collect::<Vec<_>>();
    let unscoped = ScopeShape::default();
    block_on(async {
        let all = list_all(&store, ListQueryShape::new(0), &unscoped).await.expect("listed");
        assert_eq!(ids(all), ["a", "b", "c", "d", "e"]);
        assert_eq!(
            sweep(&store, 25, &ScopeShape::tenant("A")).await.expect("swept"),
            ["a", "b", "c"]
        );
        assert_eq!(store.delete("d", &unscoped).await.expect("deleted"), Deleted::Ok);
        assert_eq!(store.delete("d", &unscoped).await.expect("deleted"), Deleted::Missing);
        let mut after = ListQueryShape::new(0);
        after.updated_after = Some(0);
        assert_eq!(ids(list_all(&store, after, &unscoped).await.expect("listed")), ["e"]);
    });
}
