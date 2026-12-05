// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A managed store of `lugos-hitl` seen through the shapes of `lugos-testing`, which describe the
//! same stores with the same JSON forms: scopes, queries and pages cross through JSON.

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    Acquired, ApprovalRecord, ApprovalUpdate, ApprovalWrite, BoxError, Created, Lease, RecordLease,
    RunClaim, RunRecord, RunWrite, SerializedRunState, StoredRun, Written,
};
use lugos_hitl as hitl;
use lugos_testing as contracts;
use serde::Serialize;
use serde::de::DeserializeOwned;

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

/// `value` read as the other crate's type of the same JSON form.
fn cross<T: Serialize, U: DeserializeOwned>(value: &T) -> U {
    serde_json::from_value(serde_json::to_value(value).expect("JSON")).expect("the same form")
}

/// A `lugos-hitl` store with the shapes of `lugos-testing`.
pub struct Bridge<S>(pub S);

impl<S: hitl::LifecycleShape> contracts::LifecycleShape for Bridge<S> {
    fn delete<'a>(
        &'a self,
        id: &'a str,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, contracts::Deleted> {
        let scope: hitl::ScopeShape = cross(scope);
        async move {
            Ok(match self.0.delete(id, &scope).await? {
                hitl::Deleted::Ok => contracts::Deleted::Ok,
                hitl::Deleted::Missing => contracts::Deleted::Missing,
            })
        }
        .boxed()
    }

    fn prune<'a>(
        &'a self,
        query: &'a contracts::PruneQueryShape,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Vec<String>> {
        let (query, scope): (hitl::PruneQueryShape, hitl::ScopeShape) =
            (cross(query), cross(scope));
        async move { self.0.prune(&query, &scope).await }.boxed()
    }

    fn list<'a>(
        &'a self,
        query: &'a contracts::ListQueryShape,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, contracts::Page> {
        let (query, scope): (hitl::ListQueryShape, hitl::ScopeShape) = (cross(query), cross(scope));
        async move { Ok(cross(&self.0.list(&query, &scope).await?)) }.boxed()
    }
}

impl<S: hitl::ManagedRunStoreShape> contracts::ManagedRunStoreShape for Bridge<S> {
    fn create<'a>(
        &'a self,
        record: RunRecord,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Created> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.create(record, &scope).await }.boxed()
    }

    fn load<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Option<RunRecord>> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.load(run_id, &scope).await }.boxed()
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Acquired> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.acquire(run_id, version, lease, now, &scope).await }.boxed()
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Written> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.write(run_id, lease, update, &scope).await }.boxed()
    }
}

impl<S: hitl::ManagedApprovalStoreShape> contracts::ManagedApprovalStoreShape for Bridge<S> {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, ()> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.save_run(run_id, state, &scope).await }.boxed()
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Option<StoredRun>> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.load_run(run_id, &scope).await }.boxed()
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, RunClaim> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.claim_run(run_id, version, &scope).await }.boxed()
    }

    fn put<'a>(
        &'a self,
        record: ApprovalRecord,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, ApprovalWrite> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.put(record, &scope).await }.boxed()
    }

    fn get<'a>(
        &'a self,
        request_id: &'a str,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Option<ApprovalRecord>> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.get(request_id, &scope).await }.boxed()
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Option<ApprovalWrite>> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.answer(request_id, version, update, &scope).await }.boxed()
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Vec<ApprovalRecord>> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.pending_for(assignee, &scope).await }.boxed()
    }

    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a contracts::ScopeShape,
    ) -> Out<'a, Vec<ApprovalRecord>> {
        let scope: hitl::ScopeShape = cross(scope);
        async move { self.0.for_run(run_id, &scope).await }.boxed()
    }
}
