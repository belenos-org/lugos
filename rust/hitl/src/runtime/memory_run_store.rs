// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The reference in-memory `RunStore` (ADR 0008, section 1), managed when given a clock (ADR
//! 0017, section 5). Durable stores are the caller's adapters.

use crate::runtime::managed::{
    AcquiredOf, Deleted, LifecycleShape, ListQueryShape, ManagedRunStoreShape, Page,
    PruneQueryShape, Row, RunRecordOf, RunWriteOf, ScopeShape, StateSlot, SummaryShape, Table,
    Zero, check_prune, page, tenant_of, unscoped,
};
use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{
    Acquired, BoxError, Clock, Created, Lease, RecordLease, RunRecord, RunStatus, RunStore,
    RunWrite, SerializedRunState, Written,
};
use std::fmt;
use std::sync::{Arc, Mutex, PoisonError};

/// An in-memory `RunStore`, for tests and single-process applications. Each method reads,
/// decides and writes under one lock, without awaiting, so concurrent writes never lose one
/// another. A managed one ([`managed_memory_run_store`]) is also a [`ManagedRunStoreShape`]; one
/// whose state slot holds `serde_json::Value` ([`MemoryRunStore::managed`]) keeps any JSON there.
pub struct MemoryRunStore<S = SerializedRunState> {
    clock: Arc<dyn Clock>,
    records: Mutex<Table<RunRecordOf<S>>>,
}

impl Default for MemoryRunStore {
    fn default() -> Self {
        managed_memory_run_store(Arc::new(Zero))
    }
}

impl<S> fmt::Debug for MemoryRunStore<S> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("MemoryRunStore").finish_non_exhaustive()
    }
}

/// Returns an empty in-memory `RunStore`.
#[must_use]
pub fn memory_run_store() -> MemoryRunStore {
    MemoryRunStore::default()
}

/// Returns an empty managed in-memory run store: each method of [`ManagedRunStoreShape`] takes a
/// scope whose tenant is a partition of its own, every write stamps the record's `updated_at`
/// with `clock`, and `delete`, `prune` and `list` act on records. Its `RunStore` methods act on
/// the unscoped partition.
#[must_use]
pub fn managed_memory_run_store(clock: Arc<dyn Clock>) -> MemoryRunStore {
    MemoryRunStore::managed(clock)
}

impl<S: StateSlot> MemoryRunStore<S> {
    /// An empty managed in-memory run store whose state slot holds `S`, as
    /// [`managed_memory_run_store`] returns for `SerializedRunState`.
    #[must_use]
    pub fn managed(clock: Arc<dyn Clock>) -> Self {
        Self { clock, records: Mutex::default() }
    }

    /// Runs `act` on the records and the scope's tenant, under the lock, without awaiting.
    fn with<T: Send + 'static>(
        &self,
        scope: &ScopeShape,
        act: impl FnOnce(&mut Table<RunRecordOf<S>>, &Option<String>, u64) -> Result<T, BoxError>,
    ) -> BoxFuture<'static, Result<T, BoxError>> {
        let outcome = tenant_of(scope).map_err(BoxError::from).and_then(|tenant| {
            let mut records = self.records.lock().unwrap_or_else(PoisonError::into_inner);
            act(&mut records, &tenant, self.clock.now())
        });
        future::ready(outcome).boxed()
    }
}

fn summaries<S>(records: &Table<RunRecordOf<S>>, tenant: &Option<String>) -> Vec<SummaryShape> {
    let summary = |row: &Row<RunRecordOf<S>>| SummaryShape {
        id: row.id.clone(),
        updated_at: row.updated_at,
        labels: row.labels.clone(),
        status: Some(row.value.status),
    };
    records.rows(tenant).map(summary).collect()
}

impl<S: StateSlot> LifecycleShape for MemoryRunStore<S> {
    fn delete<'a>(
        &'a self,
        id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Deleted, BoxError>> {
        self.with(scope, |records, tenant, _| {
            Ok(if records.delete(id, tenant) { Deleted::Ok } else { Deleted::Missing })
        })
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<String>, BoxError>> {
        self.with(scope, |records, tenant, _| {
            check_prune(query)?;
            let kept = query.status.as_deref().unwrap_or(&[RunStatus::Ended]);
            let deleted: Vec<String> = summaries(records, tenant)
                .into_iter()
                .filter(|item| item.updated_at < query.before)
                .filter(|item| {
                    item.status.is_some_and(|s| s != RunStatus::Running && kept.contains(&s))
                })
                .take(query.limit.unwrap_or(usize::MAX))
                .map(|item| item.id)
                .collect();
            for id in &deleted {
                records.delete(id, tenant);
            }
            Ok(deleted)
        })
    }

    fn list<'a>(
        &'a self,
        query: &'a ListQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Page, BoxError>> {
        self.with(scope, |records, tenant, _| Ok(page(summaries(records, tenant), query)?))
    }
}

impl<S: StateSlot> ManagedRunStoreShape<S> for MemoryRunStore<S> {
    fn create<'a>(
        &'a self,
        record: S::Record,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Created, BoxError>> {
        let record: RunRecordOf<S> = record.into();
        self.with(scope, |records, tenant, now| {
            if records.get(&record.run_id, tenant).is_some() {
                return Ok(Created::Conflict);
            }
            let id = record.run_id.clone();
            records.set(&id, record, tenant, scope, now);
            Ok(Created::Ok)
        })
    }

    fn load<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<S::Record>, BoxError>> {
        self.with(scope, |records, tenant, _| {
            Ok(records.get(run_id, tenant).cloned().map(S::Record::from))
        })
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<S::Acquired, BoxError>> {
        self.with(scope, |records, tenant, stamp| {
            let Some(record) = records.get(run_id, tenant) else {
                return Ok(S::Acquired::from(AcquiredOf::Missing));
            };
            let held = record.lease.as_ref().is_some_and(|held| now < held.expires_at);
            if record.version != version || record.status == RunStatus::Ended || held {
                return Ok(S::Acquired::from(AcquiredOf::Conflict(record.clone())));
            }
            let mut acquired = record.clone();
            acquired.version = version + 1;
            acquired.lease = Some(lease);
            acquired.status = RunStatus::Running;
            records.set(run_id, acquired.clone(), tenant, scope, stamp);
            Ok(S::Acquired::from(AcquiredOf::Ok(acquired)))
        })
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: S::Write,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Written, BoxError>> {
        let update: RunWriteOf<S> = update.into();
        self.with(scope, |records, tenant, now| {
            let Some(held) = records.get(run_id, tenant) else { return Ok(Written::Lost) };
            let owned = held.lease.as_ref().is_some_and(|held| held.owner == lease.owner);
            if held.status == RunStatus::Ended || !owned || held.version != lease.version {
                return Ok(Written::Lost);
            }
            let mut record = held.clone();
            if let Some(state) = update.state {
                record.state = state;
            }
            record.status = update.status.unwrap_or(record.status);
            record.end = update.end.or_else(|| record.end.take());
            if let Some(entry) = update.entry {
                record.journal.retain(|kept| kept.key != entry.key);
                record.journal.push(entry);
            }
            record.lease =
                update.expires_at.map(|expires_at| RecordLease { owner: lease.owner, expires_at });
            records.set(run_id, record, tenant, scope, now);
            Ok(Written::Ok)
        })
    }
}

impl RunStore for MemoryRunStore {
    fn create(&self, record: RunRecord) -> BoxFuture<'_, Result<Created, BoxError>> {
        ManagedRunStoreShape::create(self, record, unscoped())
    }

    fn load<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<RunRecord>, BoxError>> {
        ManagedRunStoreShape::load(self, run_id, unscoped())
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
    ) -> BoxFuture<'a, Result<Acquired, BoxError>> {
        ManagedRunStoreShape::acquire(self, run_id, version, lease, now, unscoped())
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
    ) -> BoxFuture<'a, Result<Written, BoxError>> {
        ManagedRunStoreShape::write(self, run_id, lease, update, unscoped())
    }
}
