// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The reference in-memory `RunStore` (ADR 0008, section 1). Durable stores are the caller's
//! adapters.

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{
    Acquired, BoxError, Created, Lease, RecordLease, RunRecord, RunStatus, RunStore, RunWrite,
    Written,
};
use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// An in-memory `RunStore`, for tests and single-process applications. Each method reads,
/// decides and writes under one lock, without awaiting, so concurrent writes never lose one
/// another.
#[derive(Debug, Default)]
pub struct MemoryRunStore(Mutex<BTreeMap<String, RunRecord>>);

/// Returns an empty in-memory `RunStore`.
#[must_use]
pub fn memory_run_store() -> MemoryRunStore {
    MemoryRunStore::default()
}

impl MemoryRunStore {
    fn with<T: Send + 'static>(
        &self,
        act: impl FnOnce(&mut BTreeMap<String, RunRecord>) -> T,
    ) -> BoxFuture<'static, Result<T, BoxError>> {
        let mut records: MutexGuard<'_, _> = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        future::ready(Ok(act(&mut records))).boxed()
    }
}

impl RunStore for MemoryRunStore {
    fn create(&self, record: RunRecord) -> BoxFuture<'_, Result<Created, BoxError>> {
        self.with(|records| {
            if records.contains_key(&record.run_id) {
                return Created::Conflict;
            }
            records.insert(record.run_id.clone(), record);
            Created::Ok
        })
    }

    fn load<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<RunRecord>, BoxError>> {
        self.with(|records| records.get(run_id).cloned())
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
    ) -> BoxFuture<'a, Result<Acquired, BoxError>> {
        self.with(|records| {
            let Some(record) = records.get_mut(run_id) else { return Acquired::Missing };
            let held = record.lease.as_ref().is_some_and(|held| now < held.expires_at);
            if record.version != version || record.status == RunStatus::Ended || held {
                return Acquired::Conflict(record.clone());
            }
            record.version = version + 1;
            record.lease = Some(lease);
            record.status = RunStatus::Running;
            Acquired::Ok(record.clone())
        })
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
    ) -> BoxFuture<'a, Result<Written, BoxError>> {
        self.with(|records| {
            let Some(record) = records.get_mut(run_id) else { return Written::Lost };
            let owned = record.lease.as_ref().is_some_and(|held| held.owner == lease.owner);
            if record.status == RunStatus::Ended || !owned || record.version != lease.version {
                return Written::Lost;
            }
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
            Written::Ok
        })
    }
}
