// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The shapes of managed run and approval stores (ADR 0017, sections 2 to 5): a store port plus
//! `delete`, `prune` and `list`, each method taking a scope whose tenant is a partition of its
//! own. `lugos-testing` declares the same shapes for its contracts, with the same JSON forms. Also
//! the tenant tables, paging and validation that the memory stores share.
//!
//! The shapes are generic over their state slot and, for approvals, their ask slot, with
//! `SerializedRunState` and `Elicitation` as defaults, as the reference's `ManagedRunStore<State>`
//! and `ManagedApprovalStore<State, Ask>` are: a store whose slots are `serde_json::Value` keeps
//! any JSON there, an envelope object or envelope text, which is what an encrypting wrapper needs.
//! This closes divergence D-16 (closed in M18).

use futures::future::BoxFuture;
use lugos_core::{
    Acquired, ApprovalRecord, ApprovalUpdate, ApprovalWrite, BoxError, Clock, Created, Elicitation,
    JournalEntry, Lease, LugosError, RecordLease, RunClaim, RunEnd, RunRecord, RunStatus, RunWrite,
    SerializedRunState, StoredRun, Written,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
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

/// `RunRecord` whose state slot holds `S`: the reference's `RunRecordOf<State>`, with the same
/// JSON form (divergence D-16, closed in M18).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecordOf<S> {
    /// The run's id.
    pub run_id: String,
    /// The run's latest state.
    pub state: S,
    /// Where the run stands.
    pub status: RunStatus,
    /// How it ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<RunEnd>,
    /// The fencing token.
    pub version: u64,
    /// The lease, if one is held.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lease: Option<RecordLease>,
    /// The journal of the run's write and external tool calls.
    pub journal: Vec<JournalEntry>,
}

/// `RunWrite` whose state slot holds `S`; the fields left `None` are kept. Start from `default()`.
#[derive(Debug, Clone, PartialEq, Default)]
#[non_exhaustive]
pub struct RunWriteOf<S> {
    /// The run's new state.
    pub state: Option<S>,
    /// The run's new status.
    pub status: Option<RunStatus>,
    /// How the run ended.
    pub end: Option<RunEnd>,
    /// A journal entry to add, or to replace by key.
    pub entry: Option<JournalEntry>,
    /// The lease's new expiry; `None` releases it.
    pub expires_at: Option<u64>,
}

/// `Acquired` over [`RunRecordOf`].
#[derive(Debug, Clone, PartialEq)]
pub enum AcquiredOf<S> {
    /// Acquired: the record, with its version incremented.
    Ok(RunRecordOf<S>),
    /// Not acquired: the current record.
    Conflict(RunRecordOf<S>),
    /// No record has that run id.
    Missing,
}

/// `StoredRun` whose state slot holds `S`.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredRunOf<S> {
    /// The state.
    pub state: S,
    /// Incremented by each save.
    pub version: u64,
    /// Whether a resume claimed it.
    pub claimed: bool,
}

/// `RunClaim` over [`StoredRunOf`].
#[derive(Debug, Clone, PartialEq)]
pub enum RunClaimOf<S> {
    /// Claimed.
    Ok(StoredRunOf<S>),
    /// Not claimed: the current stored run.
    Conflict(StoredRunOf<S>),
    /// No stored run has that id.
    Missing,
}

/// `ApprovalRecord` whose ask slot holds `A`: the reference's `ApprovalRecordOf<Ask>`, with the
/// same JSON form (divergence D-16, closed in M18). Its fields are `record`'s, whose own
/// `elicitation` stays `None`, and `elicitation`, the ask slot.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ApprovalRecordOf<A> {
    /// The record's other fields.
    #[serde(flatten)]
    pub record: ApprovalRecord,
    /// The ask slot: the question of an elicitation request.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elicitation: Option<A>,
}

/// `ApprovalWrite` over [`ApprovalRecordOf`].
#[derive(Debug, Clone, PartialEq)]
pub enum ApprovalWriteOf<A> {
    /// Written: the record as stored.
    Ok(ApprovalRecordOf<A>),
    /// Not written: the current record.
    Conflict(ApprovalRecordOf<A>),
}

/// What a managed store's state slot holds: the record types of its methods, which convert from
/// and to the generic ones. `SerializedRunState` gives the core's types; `serde_json::Value` the
/// generic ones, so a store can hold sealed values (divergence D-16, closed in M18).
pub trait StateSlot: Clone + Send + Sync + 'static {
    /// The run record: `RunRecord`, or `RunRecordOf<Self>`.
    type Record: From<RunRecordOf<Self>> + Into<RunRecordOf<Self>> + Send + 'static;
    /// The write: `RunWrite`, or `RunWriteOf<Self>`.
    type Write: Into<RunWriteOf<Self>> + Send + 'static;
    /// The answer to `acquire`.
    type Acquired: From<AcquiredOf<Self>> + Send + 'static;
    /// The stored run of an approval store.
    type Stored: From<StoredRunOf<Self>> + Send + 'static;
    /// The answer to `claim_run`.
    type Claim: From<RunClaimOf<Self>> + Send + 'static;
}

/// What a managed approval store's ask slot holds: `Elicitation` gives the core's records,
/// `serde_json::Value` the generic ones.
pub trait AskSlot: Clone + Send + Sync + 'static {
    /// The approval record: `ApprovalRecord`, or `ApprovalRecordOf<Self>`.
    type Record: From<ApprovalRecordOf<Self>> + Into<ApprovalRecordOf<Self>> + Send + 'static;
    /// The answer to `put` and `answer`.
    type Write: From<ApprovalWriteOf<Self>> + Send + 'static;
}

impl StateSlot for SerializedRunState {
    type Record = RunRecord;
    type Write = RunWrite;
    type Acquired = Acquired;
    type Stored = StoredRun;
    type Claim = RunClaim;
}

impl StateSlot for Value {
    type Record = RunRecordOf<Value>;
    type Write = RunWriteOf<Value>;
    type Acquired = AcquiredOf<Value>;
    type Stored = StoredRunOf<Value>;
    type Claim = RunClaimOf<Value>;
}

impl AskSlot for Elicitation {
    type Record = ApprovalRecord;
    type Write = ApprovalWrite;
}

impl AskSlot for Value {
    type Record = ApprovalRecordOf<Value>;
    type Write = ApprovalWriteOf<Value>;
}

impl From<RunRecord> for RunRecordOf<SerializedRunState> {
    fn from(record: RunRecord) -> Self {
        let RunRecord { run_id, state, status, end, version, lease, journal } = record;
        Self { run_id, state, status, end, version, lease, journal }
    }
}

impl From<RunRecordOf<SerializedRunState>> for RunRecord {
    fn from(record: RunRecordOf<SerializedRunState>) -> Self {
        let RunRecordOf { run_id, state, status, end, version, lease, journal } = record;
        Self { run_id, state, status, end, version, lease, journal }
    }
}

impl From<RunWrite> for RunWriteOf<SerializedRunState> {
    fn from(write: RunWrite) -> Self {
        let (state, status, end, entry) = (write.state, write.status, write.end, write.entry);
        Self { state, status, end, entry, expires_at: write.expires_at }
    }
}

impl From<AcquiredOf<SerializedRunState>> for Acquired {
    fn from(acquired: AcquiredOf<SerializedRunState>) -> Self {
        match acquired {
            AcquiredOf::Ok(record) => Self::Ok(record.into()),
            AcquiredOf::Conflict(record) => Self::Conflict(record.into()),
            AcquiredOf::Missing => Self::Missing,
        }
    }
}

impl From<StoredRunOf<SerializedRunState>> for StoredRun {
    fn from(StoredRunOf { state, version, claimed }: StoredRunOf<SerializedRunState>) -> Self {
        Self { state, version, claimed }
    }
}

impl From<RunClaimOf<SerializedRunState>> for RunClaim {
    fn from(claim: RunClaimOf<SerializedRunState>) -> Self {
        match claim {
            RunClaimOf::Ok(run) => Self::Ok(run.into()),
            RunClaimOf::Conflict(run) => Self::Conflict(run.into()),
            RunClaimOf::Missing => Self::Missing,
        }
    }
}

impl From<ApprovalRecord> for ApprovalRecordOf<Elicitation> {
    fn from(mut record: ApprovalRecord) -> Self {
        Self { elicitation: record.elicitation.take(), record }
    }
}

impl From<ApprovalRecordOf<Elicitation>> for ApprovalRecord {
    fn from(ApprovalRecordOf { record, elicitation }: ApprovalRecordOf<Elicitation>) -> Self {
        Self { elicitation, ..record }
    }
}

impl From<ApprovalWriteOf<Elicitation>> for ApprovalWrite {
    fn from(write: ApprovalWriteOf<Elicitation>) -> Self {
        match write {
            ApprovalWriteOf::Ok(record) => Self::Ok(record.into()),
            ApprovalWriteOf::Conflict(record) => Self::Conflict(record.into()),
        }
    }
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

/// A managed run store: the run store port, scoped, with the lifecycle methods. Its state slot
/// holds `S`: with the default, it is the run store port's shape; with `serde_json::Value`, it
/// keeps any JSON there (divergence D-16, closed in M18).
pub trait ManagedRunStoreShape<S: StateSlot = SerializedRunState>: LifecycleShape {
    /// Creates a record, unless one with its run id exists under the scope.
    fn create<'a>(
        &'a self,
        record: S::Record,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Created, BoxError>>;

    /// The record of a run, if any.
    fn load<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<S::Record>, BoxError>>;

    /// Acquires the lease of a run whose record is at `version`, at time `now`.
    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<S::Acquired, BoxError>>;

    /// Writes `update` if `lease` still holds.
    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: S::Write,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Written, BoxError>>;
}

/// A managed approval store, whose unit is a run id: its stored run and every approval record of
/// the run. Its state slot holds `S` and its ask slot `A`: with the defaults, it is the approval
/// store port's shape; with `serde_json::Value`, it keeps any JSON there (divergence D-16, closed
/// in M18).
pub trait ManagedApprovalStoreShape<S: StateSlot = SerializedRunState, A: AskSlot = Elicitation>:
    LifecycleShape
{
    /// Stores the state of an interrupted run.
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: S,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<(), BoxError>>;

    /// The stored run, if any.
    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<S::Stored>, BoxError>>;

    /// Claims the stored run at `version`.
    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<S::Claim, BoxError>>;

    /// Stores a new record, unless one with its request id exists.
    fn put<'a>(
        &'a self,
        record: A::Record,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<A::Write, BoxError>>;

    /// A record, if any.
    fn get<'a>(
        &'a self,
        request_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<A::Record>, BoxError>>;

    /// Answers a record at `version`; `None` when no record has that id.
    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<A::Write>, BoxError>>;

    /// The pending records, of `assignee` if given, oldest first.
    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<A::Record>, BoxError>>;

    /// The records of a run.
    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<A::Record>, BoxError>>;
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
