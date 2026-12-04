// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The run store port and its records: what it holds for one run (ADR 0008, section 1).

use super::BoxError;
use crate::domain::journal::{JournalEntry, RunEnd, Save};
use crate::domain::run_state::SerializedRunState;
use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};

/// Where a run record stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    /// A process runs it, or did until it died.
    Running,
    /// It waits for an answer.
    Interrupted,
    /// It ended; the record never changes again.
    Ended,
}

/// The lease a record holds: who may execute the run, until when (milliseconds).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordLease {
    /// The lease's owner.
    pub owner: String,
    /// When it expires.
    pub expires_at: u64,
}

/// What a run store holds for one run. JSON-safe.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    /// The run's id.
    pub run_id: String,
    /// The run's latest state.
    pub state: SerializedRunState,
    /// Where the run stands.
    pub status: RunStatus,
    /// How it ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<RunEnd>,
    /// The fencing token: only acquiring the lease increments it.
    pub version: u64,
    /// The lease, if one is held.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease: Option<RecordLease>,
    /// The journal of the run's write and external tool calls.
    pub journal: Vec<JournalEntry>,
}

/// A lease: who may execute the run, until when (milliseconds), under which fencing version.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lease {
    /// The lease's owner.
    pub owner: String,
    /// The record's version when the lease was acquired: the fencing token.
    pub version: u64,
    /// When it expires.
    pub expires_at: u64,
}

/// What one write changes in a record; the fields left `None` are kept. `expires_at` renews the
/// lease, or releases it when `None`.
#[derive(Debug, Clone, PartialEq, Default)]
#[non_exhaustive]
pub struct RunWrite {
    /// The run's new state.
    pub state: Option<SerializedRunState>,
    /// The run's new status.
    pub status: Option<RunStatus>,
    /// How the run ended.
    pub end: Option<RunEnd>,
    /// A journal entry to add, or to replace by key.
    pub entry: Option<JournalEntry>,
    /// The lease's new expiry; `None` releases it.
    pub expires_at: Option<u64>,
}

/// The answer to creating a record: created, or a record with that run id already exists.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Created {
    /// Created.
    Ok,
    /// A record with that run id exists.
    Conflict,
}

/// The answer to acquiring a lease: acquired, held by another owner, or no such run.
#[derive(Debug, Clone, PartialEq)]
pub enum Acquired {
    /// Acquired: the record, with its version incremented.
    Ok(RunRecord),
    /// Another owner holds an unexpired lease, or the version moved: the current record.
    Conflict(RunRecord),
    /// No record has that run id.
    Missing,
}

/// The answer to a fenced write: written, or the lease was lost to another owner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Written {
    /// Written.
    Ok,
    /// Fenced out: nothing was written.
    Lost,
}

/// Stores run records (ADR 0008, section 1). Every write is fenced by the lease's owner and
/// version, so that only the execution holding the run changes it.
pub trait RunStore: Send + Sync {
    /// Creates a record, unless one with its run id exists.
    fn create(&self, record: RunRecord) -> BoxFuture<'_, Result<Created, BoxError>>;

    /// The record of a run, if any.
    fn load<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<RunRecord>, BoxError>>;

    /// Acquires the lease of a run whose record is at `version`, at time `now`.
    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
    ) -> BoxFuture<'a, Result<Acquired, BoxError>>;

    /// Writes `update` if `lease` (its owner and version; its expiry is ignored) still holds.
    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
    ) -> BoxFuture<'a, Result<Written, BoxError>>;
}

/// A durable run's view of its store: the journal it started with, and its save points.
pub trait SavePort: Send + Sync {
    /// The journal the run started with.
    fn journal(&self) -> &[JournalEntry];

    /// Writes a save point.
    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>>;
}
