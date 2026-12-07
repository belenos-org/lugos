// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Scoped views (ADR 0017, section 4): a managed store bound to one scope, with the core port's
//! methods and the lifecycle methods and no `scope` argument. A view is no managed store, so it
//! cannot be scoped again.

use super::managed::{ManagedConversationStoreShape, ManagedKind};
use futures::future::BoxFuture;
use lugos_core::{
    Acquired, ApprovalRecord, ApprovalStore, ApprovalUpdate, ApprovalWrite, BoxError,
    ConversationExchange, ConversationStore, Created, Lease, RecordLease, RunClaim, RunRecord,
    RunStore, RunWrite, SerializedRunState, StoredRun, Written,
};
use lugos_hitl::{
    Deleted, LifecycleShape, ListQueryShape, ManagedApprovalStoreShape, ManagedRunStoreShape, Page,
    PruneQueryShape, ScopeShape,
};
use std::sync::Arc;

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

/// The lifecycle methods of a view: those of its store, under the view's scope.
pub trait ScopedLifecycle: Send + Sync {
    /// Deletes one unit and everything it holds.
    fn delete<'a>(&'a self, id: &'a str) -> Out<'a, Deleted>;
    /// Deletes the units `query` selects; their ids.
    fn prune<'a>(&'a self, query: &'a PruneQueryShape) -> Out<'a, Vec<String>>;
    /// One page of the scope's units.
    fn list<'a>(&'a self, query: &'a ListQueryShape) -> Out<'a, Page>;
}

/// A managed store bound to one scope; made by [`scoped`].
pub struct Scoped<T: ?Sized> {
    store: Arc<T>,
    scope: ScopeShape,
}

/// A run store bound to one scope: it goes wherever a `RunStore` goes.
pub type RunStoreView = Scoped<dyn ManagedRunStoreShape>;
/// An approval store bound to one scope: it goes wherever an `ApprovalStore` goes.
pub type ApprovalStoreView = Scoped<dyn ManagedApprovalStoreShape>;
/// A conversation store bound to one scope: it goes wherever a `ConversationStore` goes.
pub type ConversationStoreView = Scoped<dyn ManagedConversationStoreShape>;

/// A view of `store` bound to `scope`: each method forwards to the store with `scope`. Build one
/// per request, where the tenant and the subject are known. A view is no managed store: it
/// cannot be scoped or audited again.
#[must_use]
pub fn scoped<T: ManagedKind + ?Sized>(store: Arc<T>, scope: ScopeShape) -> Scoped<T> {
    Scoped { store, scope }
}

impl<T: LifecycleShape + ?Sized> ScopedLifecycle for Scoped<T> {
    fn delete<'a>(&'a self, id: &'a str) -> Out<'a, Deleted> {
        self.store.delete(id, &self.scope)
    }

    fn prune<'a>(&'a self, query: &'a PruneQueryShape) -> Out<'a, Vec<String>> {
        self.store.prune(query, &self.scope)
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape) -> Out<'a, Page> {
        self.store.list(query, &self.scope)
    }
}

impl RunStore for Scoped<dyn ManagedRunStoreShape> {
    fn create(&self, record: RunRecord) -> Out<'_, Created> {
        self.store.create(record, &self.scope)
    }

    fn load<'a>(&'a self, run_id: &'a str) -> Out<'a, Option<RunRecord>> {
        self.store.load(run_id, &self.scope)
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
    ) -> Out<'a, Acquired> {
        self.store.acquire(run_id, version, lease, now, &self.scope)
    }

    fn write<'a>(&'a self, run_id: &'a str, lease: Lease, update: RunWrite) -> Out<'a, Written> {
        self.store.write(run_id, lease, update, &self.scope)
    }
}

impl ApprovalStore for Scoped<dyn ManagedApprovalStoreShape> {
    fn save_run<'a>(&'a self, run_id: &'a str, state: SerializedRunState) -> Out<'a, ()> {
        self.store.save_run(run_id, state, &self.scope)
    }

    fn load_run<'a>(&'a self, run_id: &'a str) -> Out<'a, Option<StoredRun>> {
        self.store.load_run(run_id, &self.scope)
    }

    fn claim_run<'a>(&'a self, run_id: &'a str, version: u64) -> Out<'a, RunClaim> {
        self.store.claim_run(run_id, version, &self.scope)
    }

    fn put(&self, record: ApprovalRecord) -> Out<'_, ApprovalWrite> {
        self.store.put(record, &self.scope)
    }

    fn get<'a>(&'a self, request_id: &'a str) -> Out<'a, Option<ApprovalRecord>> {
        self.store.get(request_id, &self.scope)
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
    ) -> Out<'a, Option<ApprovalWrite>> {
        self.store.answer(request_id, version, update, &self.scope)
    }

    fn pending_for<'a>(&'a self, assignee: Option<&'a str>) -> Out<'a, Vec<ApprovalRecord>> {
        self.store.pending_for(assignee, &self.scope)
    }

    fn for_run<'a>(&'a self, run_id: &'a str) -> Out<'a, Vec<ApprovalRecord>> {
        self.store.for_run(run_id, &self.scope)
    }
}

impl ConversationStore for Scoped<dyn ManagedConversationStoreShape> {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
    ) -> Out<'a, Vec<ConversationExchange>> {
        self.store.load(conversation_id, last, &self.scope)
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
    ) -> Out<'a, ()> {
        self.store.append(conversation_id, exchange, &self.scope)
    }
}
