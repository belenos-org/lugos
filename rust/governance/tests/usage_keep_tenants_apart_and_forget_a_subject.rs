// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/usage/keep-tenants-apart-and-forget-a-subject.test.ts
//!
//! Task: keep each tenant's records apart with a view per request, record who deletes what,
//! sweep old records in the documented order, and forget every record of one subject. `scoped`
//! and `audited` take a managed store as `Arc<dyn ManagedRunStoreShape>` (or the approval or
//! conversation shape), which a concrete store coerces to; `forget` takes the lifecycle of each.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    ApprovalStore, BoxError, ConversationStore, ErrorCode, LugosError, RunStatus, RunStore,
};
use lugos_governance::{
    ApprovalStoreView, AuditEntry, AuditOptions, Audited, ConversationStoreView, ForgetStores,
    Forgotten, ManagedConversationStoreShape, RunStoreView, ScopedLifecycle, audited, forget,
    scoped,
};
use lugos_hitl::{
    LifecycleShape, ManagedApprovalStoreShape, ManagedRunStoreShape, PruneQueryShape, ScopeShape,
    managed_memory_approval_store, managed_memory_run_store,
};
use serde_json::json;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use support::{MovableClock, conversations, ended, exchange, from_json, state};

/// given audited managed stores and a view per tenant and subject, when records are written,
/// swept and forgotten, then each tenant sees only its own records, each deletion gives an
/// entry, and forget removes the subject runs first
#[test]
fn keep_tenants_apart_and_forget_a_subject() {
    let clock = MovableClock::new(1_000);
    let entries = Arc::new(Mutex::new(Vec::<AuditEntry>::new()));
    let held = Arc::clone(&entries);
    // Build the audited stores per request too: `actor` is whoever deletes or prunes.
    let mut audit = AuditOptions::new(
        move |entry| {
            held.lock().expect("unpoisoned").push(entry);
            future::ready(Ok(())).boxed()
        },
        clock.clone(),
    );
    audit.actor = Some("ops".to_owned());
    let run_store: Arc<Audited<dyn ManagedRunStoreShape>> =
        Arc::new(audited(Arc::new(managed_memory_run_store(clock.clone())), audit.clone()));
    let approval_store: Arc<Audited<dyn ManagedApprovalStoreShape>> =
        Arc::new(audited(Arc::new(managed_memory_approval_store(clock.clone())), audit.clone()));
    let conversation_store: Arc<Audited<dyn ManagedConversationStoreShape>> =
        Arc::new(audited(conversations(clock.clone()), audit.clone()));

    // One view per request, where the tenant and the subject are known. A view is a store: pass
    // it to `create_approvals`, to `RunOptions::conversation` or to a desk's `runs`.
    let views_for = |tenant: &str, subject: &str| {
        let scope: ScopeShape =
            from_json(json!({ "tenant": tenant, "labels": { "subject": subject } }));
        let runs: RunStoreView = scoped(run_store.clone(), scope.clone());
        let approvals: ApprovalStoreView = scoped(approval_store.clone(), scope.clone());
        let conversations: ConversationStoreView = scoped(conversation_store.clone(), scope);
        (runs, approvals, conversations)
    };
    let acme_ada = views_for("acme", "ada");
    let acme_bob = views_for("acme", "bob");
    let globex_ada = views_for("globex", "ada");
    block_on(async {
        for (index, (runs, approvals, talks)) in
            [&acme_ada, &acme_bob, &globex_ada].into_iter().enumerate()
        {
            let run_id = format!("run-{index}");
            runs.create(ended(&run_id, "support")).await.expect("created");
            approvals.save_run(&run_id, state(&run_id, "support")).await.expect("saved");
            talks
                .append(&format!("thread-{index}"), exchange(&run_id, "Hi", "Hello"))
                .await
                .expect("appended");
        }

        // The same id under another tenant is another record, and a view never reads across.
        assert!(acme_ada.0.load("run-2").await.expect("read").is_none());
        let found = globex_ada.0.load("run-2").await.expect("read").expect("a record");
        assert_eq!(found.status, RunStatus::Ended);

        // A retention sweep, from your own job: runs first, then their approvals, then the rest.
        clock.set(5_000);
        let acme_scope = ScopeShape::tenant("acme");
        let acme = scoped(run_store.clone() as Arc<dyn ManagedRunStoreShape>, acme_scope.clone());
        let mut query = PruneQueryShape::new(2_000);
        query.status = Some(vec![RunStatus::Ended]);
        query.limit = Some(1);
        let deleted = ScopedLifecycle::prune(&acme, &query).await.expect("pruned");
        for run_id in &deleted {
            approval_store.delete(run_id, &acme_scope).await.expect("deleted");
        }
        assert_eq!(deleted, ["run-0"]);
        let kept = entries.lock().expect("unpoisoned").clone();
        let seen: Vec<(String, Option<String>, Option<String>)> = kept
            .iter()
            .map(|entry| (entry.kind.clone(), entry.store.clone(), entry.id.clone()))
            .collect();
        assert_eq!(
            seen,
            [
                ("store.pruned".to_owned(), Some("run".to_owned()), None),
                ("store.deleted".to_owned(), Some("approval".to_owned()), Some("run-0".to_owned())),
            ]
        );
        let first = &kept[0];
        assert_eq!(
            (first.actor.as_deref(), first.tenant.as_deref(), first.count, first.before),
            (Some("ops"), Some("acme"), Some(1), Some(2_000))
        );

        // Forget a subject in one tenant: empty labels are refused, never "every record".
        let mut stores = ForgetStores::default();
        stores.runs = Some(run_store.clone());
        stores.approvals = Some(approval_store.clone());
        stores.conversations = Some(conversation_store.clone());
        let bob = BTreeMap::from([("subject".to_owned(), "bob".to_owned())]);
        let forgotten: Forgotten = forget(&stores, &bob, &acme_scope).await.expect("forgot");
        let expected: Forgotten = from_json(json!({
            "runs": ["run-1"], "approvals": ["run-1"], "conversations": ["thread-1"],
        }));
        assert_eq!(forgotten, expected);
        let refused =
            forget(&stores, &BTreeMap::new(), &ScopeShape::default()).await.expect_err("refused");
        let refused = refused.downcast_ref::<LugosError>().expect("a lugos error");
        assert_eq!(refused.code, ErrorCode::ConfigInvalid);
        assert_eq!(
            ConversationStore::load(&globex_ada.2, "thread-2", 5).await.expect("read").len(),
            1
        );

        // A sink that fails makes the deletion fail with audit_failed, after it took effect.
        let mut strict_audit = audit.clone();
        strict_audit.sink = Arc::new(|_| -> BoxFuture<'static, Result<(), BoxError>> {
            future::ready(Err(BoxError::from("log store down"))).boxed()
        });
        let strict = audited(
            Arc::new(managed_memory_run_store(clock.clone())) as Arc<dyn ManagedRunStoreShape>,
            strict_audit,
        );
        let unscoped = ScopeShape::default();
        strict.create(ended("r", "support"), &unscoped).await.expect("created");
        let failed = strict.delete("r", &unscoped).await.expect_err("refused");
        let failure = failed.downcast_ref::<lugos_governance::AuditFailed>().expect("audit_failed");
        assert_eq!(failure.code(), "audit_failed");
        assert!(strict.load("r", &unscoped).await.expect("read").is_none());
    });
    // A view's lifecycle takes no scope: `ScopedLifecycle::delete(&view, id)`.
    let _: &dyn ScopedLifecycle = &acme_ada.0;
    let _: &dyn RunStore = &acme_ada.0;
}
