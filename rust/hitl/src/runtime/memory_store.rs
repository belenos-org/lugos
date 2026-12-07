// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The reference in-memory `ApprovalStore` (ADR 0004, section 4), managed when given a clock
//! (ADR 0017, section 5). `to_json` and `from_json` let a test simulate a restart; durable stores
//! are the caller's adapters.

use crate::runtime::managed::{
    ApprovalRecordOf, ApprovalWriteOf, AskSlot, Deleted, LabelsShape, LifecycleShape,
    ListQueryShape, ManagedApprovalStoreShape, Page, PruneQueryShape, Row, RunClaimOf, ScopeShape,
    StateSlot, StoredRunOf, SummaryShape, Table, Zero, check_prune, page, tenant_of, unscoped,
};
use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{
    ApprovalRecord, ApprovalStatus, ApprovalStore, ApprovalUpdate, ApprovalWrite, BoxError, Clock,
    Elicitation, RunClaim, SerializedRunState, StoredRun,
};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::sync::{Arc, Mutex, PoisonError};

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
    /// Its labels; absent in a form written before M14 or by a store without a clock.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub labels: Option<LabelsShape>,
    /// When it was last written; absent as `labels` is.
    #[serde(default, rename = "updatedAt", skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<u64>,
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
    /// Its labels; absent in a form written before M14 or by a store without a clock.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub labels: Option<LabelsShape>,
    /// When it was last written; absent as `labels` is.
    #[serde(default, rename = "updatedAt", skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<u64>,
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

/// The stored runs and the approval records of a store.
#[derive(Debug)]
struct Held<S, A> {
    runs: Table<StoredRunOf<S>>,
    records: Table<ApprovalRecordOf<A>>,
}

/// An in-memory `ApprovalStore` that serializes to JSON, for tests and single-process
/// applications. Each method reads, decides and writes under one lock, without awaiting, so
/// concurrent writes never lose one another. A managed one ([`managed_memory_approval_store`]) is
/// also a [`ManagedApprovalStoreShape`], whose unit is a run id: its stored run and every approval
/// record of the run. One whose slots hold `serde_json::Value` ([`MemoryApprovalStore::managed`])
/// keeps any JSON there.
pub struct MemoryApprovalStore<S = SerializedRunState, A = Elicitation> {
    clock: Arc<dyn Clock>,
    managed: bool,
    held: Mutex<Held<S, A>>,
}

impl Default for MemoryApprovalStore {
    fn default() -> Self {
        Self::from_json(MemoryApprovalStoreJson::default())
    }
}

impl<S, A> fmt::Debug for MemoryApprovalStore<S, A> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("MemoryApprovalStore").finish_non_exhaustive()
    }
}

/// Returns an empty in-memory `ApprovalStore`.
#[must_use]
pub fn memory_approval_store() -> MemoryApprovalStore {
    MemoryApprovalStore::default()
}

/// Returns an empty managed in-memory approval store: each method of
/// [`ManagedApprovalStoreShape`] takes a scope whose tenant is a partition of its own, every write
/// stamps `updated_at` with `clock`, and `delete`, `prune` and `list` act on run ids. Its
/// `ApprovalStore` methods act on the unscoped partition, and its JSON form keeps labels and times.
#[must_use]
pub fn managed_memory_approval_store(clock: Arc<dyn Clock>) -> MemoryApprovalStore {
    MemoryApprovalStore::managed_from_json(MemoryApprovalStoreJson::default(), clock)
}

fn row<V>(
    id: &str,
    value: V,
    tenant: Option<String>,
    labels: Option<LabelsShape>,
    at: Option<u64>,
) -> Row<V> {
    let (labels, updated_at) = (labels.unwrap_or_default(), at.unwrap_or(0));
    Row { id: id.to_owned(), value, tenant, labels, updated_at }
}

impl MemoryApprovalStore {
    /// A store holding what a store's `to_json` returned, for example after a round trip through
    /// JSON text. A form written before M14 loads as unscoped entries with no labels and
    /// `updated_at` 0. Its JSON form has no labels and no times, as before M14.
    #[must_use]
    pub fn from_json(json: MemoryApprovalStoreJson) -> Self {
        Self { managed: false, ..Self::managed_from_json(json, Arc::new(Zero)) }
    }

    /// A managed store holding what a store's `to_json` returned, as [`Self::from_json`], whose
    /// writes read `clock`.
    #[must_use]
    pub fn managed_from_json(json: MemoryApprovalStoreJson, clock: Arc<dyn Clock>) -> Self {
        let runs = json.runs.into_iter().map(|entry| {
            let run =
                StoredRunOf { state: entry.state, version: entry.version, claimed: entry.claimed };
            row(&entry.run_id, run, entry.tenant, entry.labels, entry.updated_at)
        });
        let records = json.records.into_iter().map(|entry| {
            let id = entry.record.request_id.clone();
            let record = ApprovalRecordOf::from(entry.record);
            row(&id, record, entry.tenant, entry.labels, entry.updated_at)
        });
        let held = Held { runs: Table(runs.collect()), records: Table(records.collect()) };
        Self { clock, managed: true, held: Mutex::new(held) }
    }

    /// The store's JSON form; with labels and times when the store is managed.
    #[must_use]
    pub fn to_json(&self) -> MemoryApprovalStoreJson {
        let held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        let runs = held.runs.0.iter().map(|held| {
            let (labels, updated_at) = self.meta(held);
            let StoredRunOf { state, version, claimed } = held.value.clone();
            let (run_id, tenant) = (held.id.clone(), held.tenant.clone());
            StoredRunEntry { run_id, state, version, claimed, tenant, labels, updated_at }
        });
        let records = held.records.0.iter().map(|held| {
            let (labels, updated_at) = self.meta(held);
            let record = ApprovalRecord::from(held.value.clone());
            let tenant = held.tenant.clone();
            ApprovalRecordEntry { record, tenant, labels, updated_at }
        });
        MemoryApprovalStoreJson { runs: runs.collect(), records: records.collect() }
    }

    /// The labels and time of a row in the JSON form: only a managed store writes them.
    fn meta<V>(&self, row: &Row<V>) -> (Option<LabelsShape>, Option<u64>) {
        (self.managed.then(|| row.labels.clone()), self.managed.then_some(row.updated_at))
    }
}

impl<S: StateSlot, A: AskSlot> MemoryApprovalStore<S, A> {
    /// An empty managed in-memory approval store whose state slot holds `S` and ask slot `A`, as
    /// [`managed_memory_approval_store`] returns for `SerializedRunState` and `Elicitation`.
    #[must_use]
    pub fn managed(clock: Arc<dyn Clock>) -> Self {
        let held = Held { runs: Table::default(), records: Table::default() };
        Self { clock, managed: true, held: Mutex::new(held) }
    }

    /// Runs `act` on the store and the scope's tenant, under the lock, without awaiting.
    fn with<T: Send + 'static>(
        &self,
        scope: &ScopeShape,
        act: impl FnOnce(&mut Held<S, A>, &Option<String>, u64) -> Result<T, BoxError>,
    ) -> BoxFuture<'static, Result<T, BoxError>> {
        let outcome = tenant_of(scope).map_err(BoxError::from).and_then(|tenant| {
            let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
            act(&mut held, &tenant, self.clock.now())
        });
        future::ready(outcome).boxed()
    }
}

impl<S, A: Clone> Held<S, A> {
    /// The records of a run.
    fn for_run(&self, run_id: &str, tenant: &Option<String>) -> Vec<ApprovalRecordOf<A>> {
        let records = self.records.rows(tenant).map(|held| &held.value);
        records.filter(|of| of.record.run_id == run_id).cloned().collect()
    }

    /// One summary per run id: its last write, and the labels of its first written part.
    fn units(&self, tenant: &Option<String>) -> Vec<SummaryShape> {
        let mut units: Vec<SummaryShape> = Vec::new();
        let runs = self.runs.rows(tenant).map(|held| (&held.id, held.updated_at, &held.labels));
        let records = self.records.rows(tenant);
        let parts = runs
            .chain(records.map(|held| (&held.value.record.run_id, held.updated_at, &held.labels)));
        for (id, updated_at, labels) in parts {
            match units.iter_mut().find(|unit| unit.id == *id) {
                Some(unit) => unit.updated_at = unit.updated_at.max(updated_at),
                None => units.push(SummaryShape {
                    id: id.clone(),
                    updated_at,
                    labels: labels.clone(),
                    status: None,
                }),
            }
        }
        units
    }

    /// Deletes a run id's unit, its stored run and its records; whether any was there.
    fn remove(&mut self, run_id: &str, tenant: &Option<String>) -> bool {
        let parts = self.for_run(run_id, tenant);
        let stored = self.runs.delete(run_id, tenant);
        for record in &parts {
            self.records.delete(&record.record.request_id, tenant);
        }
        stored || !parts.is_empty()
    }
}

impl<S: StateSlot, A: AskSlot> LifecycleShape for MemoryApprovalStore<S, A> {
    fn delete<'a>(
        &'a self,
        id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Deleted, BoxError>> {
        self.with(scope, |held, tenant, _| {
            Ok(if held.remove(id, tenant) { Deleted::Ok } else { Deleted::Missing })
        })
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<String>, BoxError>> {
        self.with(scope, |held, tenant, _| {
            check_prune(query)?;
            let answerable = |run_id: &str| {
                held.for_run(run_id, tenant).iter().any(|record| {
                    let record = &record.record;
                    record.status == ApprovalStatus::Pending && record.expires_at > query.before
                })
            };
            let deleted: Vec<String> = held
                .units(tenant)
                .into_iter()
                .filter(|unit| unit.updated_at < query.before)
                .filter(|unit| held.runs.get(&unit.id, tenant).is_some() && !answerable(&unit.id))
                .take(query.limit.unwrap_or(usize::MAX))
                .map(|unit| unit.id)
                .collect();
            for id in &deleted {
                held.remove(id, tenant);
            }
            Ok(deleted)
        })
    }

    fn list<'a>(
        &'a self,
        query: &'a ListQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Page, BoxError>> {
        self.with(scope, |held, tenant, _| Ok(page(held.units(tenant), query)?))
    }
}

impl<S: StateSlot, A: AskSlot> ManagedApprovalStoreShape<S, A> for MemoryApprovalStore<S, A> {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: S,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        self.with(scope, |held, tenant, now| {
            let version = held.runs.get(run_id, tenant).map_or(0, |run| run.version) + 1;
            let run = StoredRunOf { state, version, claimed: false };
            held.runs.set(run_id, run, tenant, scope, now);
            Ok(())
        })
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<S::Stored>, BoxError>> {
        self.with(scope, |held, tenant, _| {
            Ok(held.runs.get(run_id, tenant).cloned().map(S::Stored::from))
        })
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<S::Claim, BoxError>> {
        self.with(scope, |held, tenant, now| {
            let Some(run) = held.runs.get(run_id, tenant) else {
                return Ok(S::Claim::from(RunClaimOf::Missing));
            };
            if run.claimed || run.version != version {
                return Ok(S::Claim::from(RunClaimOf::Conflict(run.clone())));
            }
            let claimed = StoredRunOf { claimed: true, ..run.clone() };
            held.runs.set(run_id, claimed.clone(), tenant, scope, now);
            Ok(S::Claim::from(RunClaimOf::Ok(claimed)))
        })
    }

    fn put<'a>(
        &'a self,
        record: A::Record,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<A::Write, BoxError>> {
        let record: ApprovalRecordOf<A> = record.into();
        self.with(scope, |held, tenant, now| {
            if let Some(stored) = held.records.get(&record.record.request_id, tenant) {
                return Ok(A::Write::from(ApprovalWriteOf::Conflict(stored.clone())));
            }
            let id = record.record.request_id.clone();
            held.records.set(&id, record.clone(), tenant, scope, now);
            Ok(A::Write::from(ApprovalWriteOf::Ok(record)))
        })
    }

    fn get<'a>(
        &'a self,
        request_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<A::Record>, BoxError>> {
        self.with(scope, |held, tenant, _| {
            Ok(held.records.get(request_id, tenant).cloned().map(A::Record::from))
        })
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<A::Write>, BoxError>> {
        self.with(scope, |held, tenant, now| {
            let Some(stored) = held.records.get(request_id, tenant) else { return Ok(None) };
            if stored.record.version != version {
                return Ok(Some(A::Write::from(ApprovalWriteOf::Conflict(stored.clone()))));
            }
            let mut record = stored.clone();
            apply(&mut record.record, update);
            record.record.version = version + 1;
            held.records.set(request_id, record.clone(), tenant, scope, now);
            Ok(Some(A::Write::from(ApprovalWriteOf::Ok(record))))
        })
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<A::Record>, BoxError>> {
        self.with(scope, |held, tenant, _| {
            let mut pending: Vec<ApprovalRecordOf<A>> = held
                .records
                .rows(tenant)
                .map(|held| &held.value)
                .filter(|of| of.record.status == ApprovalStatus::Pending)
                .filter(|of| {
                    assignee.is_none_or(|who| of.record.assignees.iter().any(|a| a == who))
                })
                .cloned()
                .collect();
            pending.sort_by_key(|of| of.record.created_at);
            Ok(pending.into_iter().map(A::Record::from).collect())
        })
    }

    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<A::Record>, BoxError>> {
        let all = |held: &mut Held<S, A>, tenant: &Option<String>, _| {
            Ok(held.for_run(run_id, tenant).into_iter().map(A::Record::from).collect())
        };
        self.with(scope, all)
    }
}

impl ApprovalStore for MemoryApprovalStore {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        ManagedApprovalStoreShape::save_run(self, run_id, state, unscoped())
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<StoredRun>, BoxError>> {
        ManagedApprovalStoreShape::load_run(self, run_id, unscoped())
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
    ) -> BoxFuture<'a, Result<RunClaim, BoxError>> {
        ManagedApprovalStoreShape::claim_run(self, run_id, version, unscoped())
    }

    fn put(&self, record: ApprovalRecord) -> BoxFuture<'_, Result<ApprovalWrite, BoxError>> {
        ManagedApprovalStoreShape::put(self, record, unscoped())
    }

    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        ManagedApprovalStoreShape::get(self, request_id, unscoped())
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
    ) -> BoxFuture<'a, Result<Option<ApprovalWrite>, BoxError>> {
        ManagedApprovalStoreShape::answer(self, request_id, version, update, unscoped())
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        ManagedApprovalStoreShape::pending_for(self, assignee, unscoped())
    }

    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        ManagedApprovalStoreShape::for_run(self, run_id, unscoped())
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
