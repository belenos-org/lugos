// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Planted approval stores over the reference memory store, each breaking one rule of the
//! approval store contract, as the reference's acceptance tests edit `memoryApprovalStore()`.

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    ApprovalRecord, ApprovalStore, ApprovalUpdate, ApprovalWrite, BoxError, RunClaim,
    SerializedRunState, StoredRun,
};
use lugos_hitl::{MemoryApprovalStore, memory_approval_store};
use lugos_testing::ContractCase;

/// The rule a planted store breaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Plant {
    /// Answers and claims with whatever version it holds, ignoring the caller's.
    VersionBlind,
    /// Drops `outcome_unknown` from every record it is given.
    DropsOutcomeUnknown,
    /// Drops `effect` from every record it is given.
    DropsEffect,
    /// Drops `request_reason` from every record it is given.
    DropsRequestReason,
}

/// A memory approval store with one rule broken.
pub struct Planted {
    inner: MemoryApprovalStore,
    plant: Plant,
}

impl Planted {
    pub fn new(plant: Plant) -> Self {
        Self { inner: memory_approval_store(), plant }
    }
}

impl ApprovalStore for Planted {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        self.inner.save_run(run_id, state)
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<StoredRun>, BoxError>> {
        self.inner.load_run(run_id)
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
    ) -> BoxFuture<'a, Result<RunClaim, BoxError>> {
        async move {
            let version = match self.plant {
                Plant::VersionBlind => {
                    self.inner.load_run(run_id).await?.map_or(0, |run| run.version)
                }
                _ => version,
            };
            self.inner.claim_run(run_id, version).await
        }
        .boxed()
    }

    fn put(&self, mut record: ApprovalRecord) -> BoxFuture<'_, Result<ApprovalWrite, BoxError>> {
        match self.plant {
            Plant::DropsOutcomeUnknown => record.outcome_unknown = None,
            Plant::DropsEffect => record.effect = None,
            Plant::DropsRequestReason => record.request_reason = None,
            Plant::VersionBlind => {}
        }
        self.inner.put(record)
    }

    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        self.inner.get(request_id)
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
    ) -> BoxFuture<'a, Result<Option<ApprovalWrite>, BoxError>> {
        async move {
            let version = match self.plant {
                Plant::VersionBlind => {
                    self.inner.get(request_id).await?.map_or(0, |record| record.version)
                }
                _ => version,
            };
            self.inner.answer(request_id, version, update).await
        }
        .boxed()
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        self.inner.pending_for(assignee)
    }

    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        self.inner.for_run(run_id)
    }
}

/// The names of the cases that failed, in the contract's order.
pub fn failed(cases: &[ContractCase]) -> Vec<String> {
    cases
        .iter()
        .filter(|case| futures::executor::block_on(case.run()).is_err())
        .map(|case| case.name.clone())
        .collect()
}
