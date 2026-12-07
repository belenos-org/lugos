// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Audited stores (ADR 0017, section 6): `delete` and `prune` give an entry each; every other
//! method passes through.

use super::audit::AuditOptions;
use super::managed::{ManagedConversationStoreShape, ManagedKind};
use crate::domain::audit::{AuditEntry, entry};
use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    Acquired, ApprovalRecord, ApprovalUpdate, ApprovalWrite, BoxError, ConversationExchange,
    Created, Lease, RecordLease, RunClaim, RunRecord, RunWrite, SerializedRunState, StoredRun,
    Written,
};
use lugos_hitl::{
    Deleted, LifecycleShape, ListQueryShape, ManagedApprovalStoreShape, ManagedRunStoreShape, Page,
    PruneQueryShape, ScopeShape,
};
use std::sync::Arc;

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

/// A managed store whose deletions give audit entries; made by [`audited`].
pub struct Audited<T: ?Sized> {
    store: Arc<T>,
    options: AuditOptions,
}

/// `store`, whose `delete` gives a `store.deleted` entry and whose `prune` a `store.pruned`
/// entry, with the tenant of the call's scope, once the operation is done: none for an unscoped
/// call, whatever `options.tenant` says, since an absent tenant is its own partition. A sink
/// failure then fails with `AuditFailed`: the deletion stands. `T` is one of the managed store
/// shapes as a trait object.
#[must_use]
pub fn audited<T: ManagedKind + ?Sized>(store: Arc<T>, options: AuditOptions) -> Audited<T> {
    Audited { store, options }
}

impl<T: ManagedKind + ?Sized> Audited<T> {
    fn store_entry(kind: &str) -> AuditEntry {
        AuditEntry { store: Some(T::KIND.to_owned()), ..entry(kind) }
    }
}

impl<T: LifecycleShape + ManagedKind + ?Sized> LifecycleShape for Audited<T> {
    fn delete<'a>(&'a self, id: &'a str, scope: &'a ScopeShape) -> Out<'a, Deleted> {
        async move {
            let deleted = self.store.delete(id, scope).await?;
            let outcome = if deleted == Deleted::Ok { "ok" } else { "missing" };
            let fields = AuditEntry {
                id: Some(id.to_owned()),
                outcome: Some(outcome.to_owned()),
                ..Self::store_entry("store.deleted")
            };
            self.options.send(fields, scope.tenant.as_deref()).await?;
            Ok(deleted)
        }
        .boxed()
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<String>> {
        async move {
            let deleted = self.store.prune(query, scope).await?;
            let fields = AuditEntry {
                count: Some(deleted.len() as u64),
                before: Some(query.before),
                ..Self::store_entry("store.pruned")
            };
            self.options.send(fields, scope.tenant.as_deref()).await?;
            Ok(deleted)
        }
        .boxed()
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape, scope: &'a ScopeShape) -> Out<'a, Page> {
        self.store.list(query, scope)
    }
}

impl ManagedRunStoreShape for Audited<dyn ManagedRunStoreShape> {
    fn create<'a>(&'a self, record: RunRecord, scope: &'a ScopeShape) -> Out<'a, Created> {
        self.store.create(record, scope)
    }

    fn load<'a>(&'a self, run_id: &'a str, scope: &'a ScopeShape) -> Out<'a, Option<RunRecord>> {
        self.store.load(run_id, scope)
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
        scope: &'a ScopeShape,
    ) -> Out<'a, Acquired> {
        self.store.acquire(run_id, version, lease, now, scope)
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
        scope: &'a ScopeShape,
    ) -> Out<'a, Written> {
        self.store.write(run_id, lease, update, scope)
    }
}

impl ManagedApprovalStoreShape for Audited<dyn ManagedApprovalStoreShape> {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
        scope: &'a ScopeShape,
    ) -> Out<'a, ()> {
        self.store.save_run(run_id, state, scope)
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<StoredRun>> {
        self.store.load_run(run_id, scope)
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        scope: &'a ScopeShape,
    ) -> Out<'a, RunClaim> {
        self.store.claim_run(run_id, version, scope)
    }

    fn put<'a>(&'a self, record: ApprovalRecord, scope: &'a ScopeShape) -> Out<'a, ApprovalWrite> {
        self.store.put(record, scope)
    }

    fn get<'a>(
        &'a self,
        request_id: &'a str,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<ApprovalRecord>> {
        self.store.get(request_id, scope)
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<ApprovalWrite>> {
        self.store.answer(request_id, version, update, scope)
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<ApprovalRecord>> {
        self.store.pending_for(assignee, scope)
    }

    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<ApprovalRecord>> {
        self.store.for_run(run_id, scope)
    }
}

impl ManagedConversationStoreShape for Audited<dyn ManagedConversationStoreShape> {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<ConversationExchange>> {
        self.store.load(conversation_id, last, scope)
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
        scope: &'a ScopeShape,
    ) -> Out<'a, ()> {
        self.store.append(conversation_id, exchange, scope)
    }
}
