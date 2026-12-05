// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The shapes of managed run and approval stores (ADR 0017, sections 2 to 5): a store port plus
//! `delete`, `prune` and `list`, each method taking a scope whose tenant is a partition of its
//! own. `lugos-testing` declares the same shapes for its contracts, with the same JSON forms. Also
//! the tenant tables, paging and validation that the memory stores share.

use futures::future::BoxFuture;
use lugos_core::{
    Acquired, ApprovalRecord, ApprovalUpdate, ApprovalWrite, BoxError, Clock, Created, Lease,
    LugosError, RecordLease, RunClaim, RunRecord, RunStatus, RunWrite, SerializedRunState,
    StoredRun, Written,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// A record's labels: the caller's string metadata, never read by lugos.
pub type LabelsShape = BTreeMap<String, String>;

/// A managed store method's scope: `tenant` partitions every method, its absence included; the
/// labels are written with a unit's first write. The default is the unscoped partition.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[non_exhaustive]
pub struct ScopeShape {
    /// The tenant; the empty string is refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tenant: Option<String>,
    /// The labels of a unit's first write.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub labels: LabelsShape,
}

impl ScopeShape {
    /// The scope of `tenant`, with no labels.
    #[must_use]
    pub fn tenant(tenant: &str) -> Self {
        Self { tenant: Some(tenant.to_owned()), labels: LabelsShape::new() }
    }

    /// The same scope with `labels`.
    #[must_use]
    pub fn with_labels<'a>(mut self, labels: impl IntoIterator<Item = (&'a str, &'a str)>) -> Self {
        self.labels = labels.into_iter().map(|(k, v)| (k.to_owned(), v.to_owned())).collect();
        self
    }
}

/// One listed unit: its id, last write time, labels and, for a run store, its status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryShape {
    /// The unit's id.
    pub id: String,
    /// When it was last written, from the store's clock.
    pub updated_at: u64,
    /// Its labels.
    pub labels: LabelsShape,
    /// A run record's status.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<RunStatus>,
}

/// `list`'s query: a `limit` from 1 to 1,000, an opaque `cursor`, and closed filters. Start
/// from [`ListQueryShape::new`] and assign fields.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct ListQueryShape {
    /// The most summaries a page holds.
    pub limit: usize,
    /// The cursor of the page before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    /// Labels a unit must all hold.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub labels: LabelsShape,
    /// Only units last written before this time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_before: Option<u64>,
    /// Only units last written at or after this time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_after: Option<u64>,
    /// Only run records in one of these statuses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<Vec<RunStatus>>,
}

impl ListQueryShape {
    /// The first page of at most `limit` summaries, unfiltered.
    #[must_use]
    pub fn new(limit: usize) -> Self {
        Self { limit, ..Self::default() }
    }
}

/// `prune`'s query: units last written before `before`, at most `limit` of them, and for a run
/// store the statuses deleted (by default `ended`). Start from [`PruneQueryShape::new`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct PruneQueryShape {
    /// The cut: units last written before it go.
    pub before: u64,
    /// The most units one prune deletes, from 1 to 1,000.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<usize>,
    /// The run statuses deleted, among `ended` and `interrupted`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<Vec<RunStatus>>,
}

impl PruneQueryShape {
    /// The units last written before `before`, with no limit.
    #[must_use]
    pub fn new(before: u64) -> Self {
        Self { before, limit: None, status: None }
    }
}

/// One page of `list`: its summaries, and the cursor of the next page unless it is the last.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Page {
    /// The summaries, ordered by `(updated_at, id)`.
    pub items: Vec<SummaryShape>,
    /// The next page's cursor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

/// The answer to `delete`: deleted, or no such unit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Deleted {
    /// Deleted.
    Ok,
    /// No unit has that id under the scope.
    Missing,
}

/// The lifecycle methods of a managed store.
pub trait LifecycleShape: Send + Sync {
    /// Deletes one unit and everything it holds.
    fn delete<'a>(
        &'a self,
        id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Deleted, BoxError>>;

    /// Deletes the units `query` selects; their ids.
    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<String>, BoxError>>;

    /// One page of the scope's units.
    fn list<'a>(
        &'a self,
        query: &'a ListQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Page, BoxError>>;
}

/// A managed run store: the run store port, scoped, with the lifecycle methods.
pub trait ManagedRunStoreShape: LifecycleShape {
    /// Creates a record, unless one with its run id exists under the scope.
    fn create<'a>(
        &'a self,
        record: RunRecord,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Created, BoxError>>;

    /// The record of a run, if any.
    fn load<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<RunRecord>, BoxError>>;

    /// Acquires the lease of a run whose record is at `version`, at time `now`.
    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Acquired, BoxError>>;

    /// Writes `update` if `lease` still holds.
    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Written, BoxError>>;
}

/// A managed approval store, whose unit is a run id: its stored run and every approval record of
/// the run.
pub trait ManagedApprovalStoreShape: LifecycleShape {
    /// Stores the state of an interrupted run.
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<(), BoxError>>;

    /// The stored run, if any.
    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<StoredRun>, BoxError>>;

    /// Claims the stored run at `version`.
    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<RunClaim, BoxError>>;

    /// Stores a new record, unless one with its request id exists.
    fn put<'a>(
        &'a self,
        record: ApprovalRecord,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<ApprovalWrite, BoxError>>;

    /// A record, if any.
    fn get<'a>(
        &'a self,
        request_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>>;

    /// Answers a record at `version`; `None` when no record has that id.
    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<ApprovalWrite>, BoxError>>;

    /// The pending records, of `assignee` if given, oldest first.
    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>>;

    /// The records of a run.
    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>>;
}

fn fail(what: &str) -> LugosError {
    LugosError::config(format!("memory store: {what}"))
}

const LIMIT: &str = "`limit` is an integer from 1 to 1,000";

fn is_limit(limit: usize) -> bool {
    (1..=1_000).contains(&limit)
}

/// The tenant of a scope; the empty tenant is refused.
pub(crate) fn tenant_of(scope: &ScopeShape) -> Result<Option<String>, LugosError> {
    match scope.tenant.as_deref() {
        Some("") => Err(fail("the tenant is the empty string")),
        tenant => Ok(tenant.map(str::to_owned)),
    }
}

/// Validates a prune query.
pub(crate) fn check_prune(query: &PruneQueryShape) -> Result<(), LugosError> {
    match query.limit {
        Some(limit) if !is_limit(limit) => Err(fail(LIMIT)),
        _ => Ok(()),
    }
}

/// One page of `summaries` for `query`, ordered by `(updated_at, id)`, or a rejection.
pub(crate) fn page(
    mut summaries: Vec<SummaryShape>,
    query: &ListQueryShape,
) -> Result<Page, LugosError> {
    if !is_limit(query.limit) {
        return Err(fail(LIMIT));
    }
    // A cursor is `updated_at:id`; the time must write back as it reads.
    let after = match query.cursor.as_deref() {
        None => None,
        Some(cursor) => {
            let parsed = cursor.split_once(':').and_then(|(at, id)| {
                let time = at.parse::<u64>().ok().filter(|time| time.to_string() == at)?;
                Some((time, id.to_owned()))
            });
            Some(parsed.ok_or_else(|| fail("the cursor was not issued by this store"))?)
        }
    };
    summaries.retain(|item| {
        query.labels.iter().all(|(key, value)| item.labels.get(key) == Some(value))
            && query.updated_before.is_none_or(|before| item.updated_at < before)
            && query.updated_after.is_none_or(|after| item.updated_at >= after)
            && query
                .status
                .as_ref()
                .is_none_or(|kept| item.status.is_some_and(|s| kept.contains(&s)))
            && after.as_ref().is_none_or(|(time, id)| (item.updated_at, &item.id) > (*time, id))
    });
    summaries.sort_by(|a, b| (a.updated_at, &a.id).cmp(&(b.updated_at, &b.id)));
    let more = summaries.len() > query.limit;
    summaries.truncate(query.limit);
    let last = summaries.last().filter(|_| more);
    let cursor = last.map(|last| format!("{}:{}", last.updated_at, last.id));
    Ok(Page { items: summaries, cursor })
}

/// What a memory store keeps beside a value: its id, tenant, labels and last write time.
#[derive(Debug, Clone)]
pub(crate) struct Row<V> {
    pub(crate) id: String,
    pub(crate) value: V,
    pub(crate) tenant: Option<String>,
    pub(crate) labels: LabelsShape,
    pub(crate) updated_at: u64,
}

/// Values by tenant and id, in the order their ids were first written.
#[derive(Debug)]
pub(crate) struct Table<V>(pub(crate) Vec<Row<V>>);

impl<V> Default for Table<V> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<V> Table<V> {
    fn index(&self, id: &str, tenant: &Option<String>) -> Option<usize> {
        self.0.iter().position(|row| row.id == id && row.tenant == *tenant)
    }

    pub(crate) fn get(&self, id: &str, tenant: &Option<String>) -> Option<&V> {
        self.index(id, tenant).map(|index| &self.0[index].value)
    }

    /// Writes `value` at `now`; a new row takes the scope's labels, an existing one keeps its own.
    pub(crate) fn set(
        &mut self,
        id: &str,
        value: V,
        tenant: &Option<String>,
        scope: &ScopeShape,
        now: u64,
    ) {
        match self.index(id, tenant) {
            Some(index) => {
                let row = &mut self.0[index];
                row.value = value;
                row.updated_at = now;
            }
            None => self.0.push(Row {
                id: id.to_owned(),
                value,
                tenant: tenant.clone(),
                labels: scope.labels.clone(),
                updated_at: now,
            }),
        }
    }

    /// Deletes a row; whether it was there.
    pub(crate) fn delete(&mut self, id: &str, tenant: &Option<String>) -> bool {
        self.index(id, tenant).map(|index| self.0.remove(index)).is_some()
    }

    /// The rows of a tenant.
    pub(crate) fn rows<'a>(
        &'a self,
        tenant: &'a Option<String>,
    ) -> impl Iterator<Item = &'a Row<V>> {
        self.0.iter().filter(move |row| row.tenant == *tenant)
    }
}

/// A clock that always reads 0: the time of a store given none.
pub(crate) struct Zero;

impl Clock for Zero {
    fn now(&self) -> u64 {
        0
    }
}

/// The unscoped partition, where the methods of the plain store ports act.
pub(crate) fn unscoped() -> &'static ScopeShape {
    static UNSCOPED: ScopeShape = ScopeShape { tenant: None, labels: BTreeMap::new() };
    &UNSCOPED
}
