// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The reference in-memory `ApprovalStore` (ADR 0004, section 4). `to_json` and `from_json` let a
//! test simulate a restart; durable stores are the caller's adapters.

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{
    ApprovalRecord, ApprovalStatus, ApprovalStore, ApprovalUpdate, ApprovalWrite, BoxError,
    RunClaim, SerializedRunState, StoredRun,
};
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// A stored run in the JSON form of a memory store. `tenant` is the partition a managed store
/// wrote it under; the methods of the plain store read only unscoped entries.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredRunEntry {
    /// The run's id.
    pub run_id: String,
    /// The interrupted run's state.
    pub state: SerializedRunState,
    /// Incremented by each save.
    pub version: u64,
    /// Whether a resume claimed it.
    pub claimed: bool,
    /// The tenant it belongs to, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tenant: Option<String>,
}

/// An approval record in the JSON form of a memory store, with its tenant, if any.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalRecordEntry {
    /// The record.
    #[serde(flatten)]
    pub record: ApprovalRecord,
    /// The tenant it belongs to, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tenant: Option<String>,
}

/// The JSON form of a memory store, as [`MemoryApprovalStore::to_json`] returns it and
/// [`MemoryApprovalStore::from_json`] reads it: the reference's `MemoryApprovalStoreJSON`. Entries
/// keep the order in which their ids were first written.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct MemoryApprovalStoreJson {
    /// The stored runs.
    pub runs: Vec<StoredRunEntry>,
    /// The approval records.
    pub records: Vec<ApprovalRecordEntry>,
}

/// An in-memory `ApprovalStore` that serializes to JSON, for tests and single-process
/// applications. Each method reads, decides and writes under one lock, without awaiting, so
/// concurrent writes never lose one another.
#[derive(Debug, Default)]
pub struct MemoryApprovalStore(Mutex<MemoryApprovalStoreJson>);

/// Returns an empty in-memory `ApprovalStore`.
#[must_use]
pub fn memory_approval_store() -> MemoryApprovalStore {
    MemoryApprovalStore::default()
}

impl MemoryApprovalStore {
    /// A store holding what a store's `to_json` returned, for example after a round trip through
    /// JSON text.
    #[must_use]
    pub fn from_json(json: MemoryApprovalStoreJson) -> Self {
        Self(Mutex::new(json))
    }

    /// The store's JSON form.
    #[must_use]
    pub fn to_json(&self) -> MemoryApprovalStoreJson {
        self.held().clone()
    }

    fn held(&self) -> MutexGuard<'_, MemoryApprovalStoreJson> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn with<T: Send + 'static>(
        &self,
        act: impl FnOnce(&mut MemoryApprovalStoreJson) -> T,
    ) -> BoxFuture<'static, Result<T, BoxError>> {
        future::ready(Ok(act(&mut self.held()))).boxed()
    }
}

fn run<'a>(json: &'a mut MemoryApprovalStoreJson, run_id: &str) -> Option<&'a mut StoredRunEntry> {
    json.runs.iter_mut().find(|entry| entry.tenant.is_none() && entry.run_id == run_id)
}

fn record<'a>(
    json: &'a mut MemoryApprovalStoreJson,
    request_id: &str,
) -> Option<&'a mut ApprovalRecord> {
    json.records
        .iter_mut()
        .find(|entry| entry.tenant.is_none() && entry.record.request_id == request_id)
        .map(|entry| &mut entry.record)
}

fn stored(entry: &StoredRunEntry) -> StoredRun {
    StoredRun { state: entry.state.clone(), version: entry.version, claimed: entry.claimed }
}

fn unscoped(json: &MemoryApprovalStoreJson) -> impl Iterator<Item = &ApprovalRecord> {
    json.records.iter().filter(|entry| entry.tenant.is_none()).map(|entry| &entry.record)
}

impl ApprovalStore for MemoryApprovalStore {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        self.with(|json| match run(json, run_id) {
            Some(entry) => {
                *entry = StoredRunEntry {
                    state,
                    version: entry.version + 1,
                    claimed: false,
                    ..entry.clone()
                };
            }
            None => {
                let run_id = run_id.to_owned();
                json.runs.push(StoredRunEntry {
                    run_id,
                    state,
                    version: 1,
                    claimed: false,
                    tenant: None,
                });
            }
        })
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<StoredRun>, BoxError>> {
        self.with(|json| run(json, run_id).map(|entry| stored(entry)))
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
    ) -> BoxFuture<'a, Result<RunClaim, BoxError>> {
        self.with(|json| match run(json, run_id) {
            None => RunClaim::Missing,
            Some(entry) if entry.claimed || entry.version != version => {
                RunClaim::Conflict(stored(entry))
            }
            Some(entry) => {
                entry.claimed = true;
                RunClaim::Ok(stored(entry))
            }
        })
    }

    fn put(&self, new: ApprovalRecord) -> BoxFuture<'_, Result<ApprovalWrite, BoxError>> {
        self.with(|json| match record(json, &new.request_id) {
            Some(held) => ApprovalWrite::Conflict(held.clone()),
            None => {
                json.records.push(ApprovalRecordEntry { record: new.clone(), tenant: None });
                ApprovalWrite::Ok(new)
            }
        })
    }

    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        self.with(|json| record(json, request_id).map(|held| held.clone()))
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
    ) -> BoxFuture<'a, Result<Option<ApprovalWrite>, BoxError>> {
        self.with(|json| {
            let held = record(json, request_id)?;
            if held.version != version {
                return Some(ApprovalWrite::Conflict(held.clone()));
            }
            apply(held, update);
            held.version = version + 1;
            Some(ApprovalWrite::Ok(held.clone()))
        })
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        self.with(|json| {
            let mut pending: Vec<ApprovalRecord> = unscoped(json)
                .filter(|record| record.status == ApprovalStatus::Pending)
                .filter(|record| {
                    assignee.is_none_or(|who| record.assignees.iter().any(|a| a == who))
                })
                .cloned()
                .collect();
            pending.sort_by_key(|record| record.created_at);
            pending
        })
    }

    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        self.with(|json| unscoped(json).filter(|record| record.run_id == run_id).cloned().collect())
    }
}

/// Sets the fields an update gives; the others keep their value.
fn apply(record: &mut ApprovalRecord, update: ApprovalUpdate) {
    record.status = update.status;
    record.answered_by = update.answered_by.or(record.answered_by.take());
    record.answered_at = update.answered_at.or(record.answered_at);
    record.reason = update.reason.or(record.reason.take());
    record.edited_input = update.edited_input.or(record.edited_input.take());
    record.content = update.content.or(record.content.take());
    record.action = update.action.or(record.action);
}
