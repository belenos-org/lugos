// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Reference managed run and approval stores written for the tests of the lifecycle contracts
//! (ADR 0017, sections 3 to 5), and a memory conversation store with one rule broken. The memory
//! run and approval stores that ship are `lugos-hitl`'s, which runs the same contracts.

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::Elicitation;
use lugos_core::{
    Acquired, ApprovalRecord, ApprovalStatus, ApprovalUpdate, ApprovalWrite, BoxError, Clock,
    ConversationExchange, Created, Lease, LugosError, RecordLease, RunClaim, RunRecord, RunStatus,
    RunWrite, SerializedRunState, StoredRun, Written,
};
use lugos_testing::{
    AcquiredOf, ApprovalRecordOf, ApprovalWriteOf, AskSlot, Deleted, LabelsShape, LifecycleShape,
    ListQueryShape, ManagedApprovalStoreShape, ManagedConversationStoreShape, ManagedRunStoreShape,
    MemoryConversationStore, Page, PruneQueryShape, RunClaimOf, RunRecordOf, ScopeShape, StateSlot,
    StoredRunOf, SummaryShape, managed_memory_conversation_store,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

fn done<'a, T: Send + 'a>(value: Result<T, BoxError>) -> Out<'a, T> {
    future::ready(value).boxed()
}

/// A row: a value, its labels and its last write time.
#[derive(Clone)]
struct Row<V> {
    id: String,
    value: V,
    labels: LabelsShape,
    updated_at: u64,
}

/// Rows by tenant, in the order their ids were first written, stamped with the clock.
struct Tables<V> {
    clock: Arc<dyn Clock>,
    tenants: Mutex<BTreeMap<Option<String>, Vec<Row<V>>>>,
}

fn tenant(scope: &ScopeShape) -> Result<Option<String>, BoxError> {
    match scope.tenant.as_deref() {
        Some("") => Err(LugosError::config("reference store: the empty tenant").into()),
        other => Ok(other.map(str::to_owned)),
    }
}

impl<V: Clone> Tables<V> {
    fn new(clock: Arc<dyn Clock>) -> Self {
        Self { clock, tenants: Mutex::default() }
    }

    fn rows(&self, scope: &ScopeShape) -> Result<Vec<Row<V>>, BoxError> {
        let tenant = tenant(scope)?;
        Ok(self.tenants.lock().unwrap().get(&tenant).cloned().unwrap_or_default())
    }

    fn get(&self, id: &str, scope: &ScopeShape) -> Result<Option<V>, BoxError> {
        Ok(self.rows(scope)?.into_iter().find(|row| row.id == id).map(|row| row.value))
    }

    fn set(&self, id: &str, value: V, scope: &ScopeShape) -> Result<(), BoxError> {
        let tenant = tenant(scope)?;
        let now = self.clock.now();
        let mut tenants = self.tenants.lock().unwrap();
        let rows = tenants.entry(tenant).or_default();
        match rows.iter_mut().find(|row| row.id == id) {
            Some(row) => {
                row.value = value;
                row.updated_at = now;
            }
            None => rows.push(Row {
                id: id.to_owned(),
                value,
                labels: scope.labels.clone(),
                updated_at: now,
            }),
        }
        Ok(())
    }

    fn delete(&self, id: &str, scope: &ScopeShape) -> Result<bool, BoxError> {
        let tenant = tenant(scope)?;
        let mut tenants = self.tenants.lock().unwrap();
        let rows = tenants.entry(tenant).or_default();
        let before = rows.len();
        rows.retain(|row| row.id != id);
        Ok(rows.len() < before)
    }
}

/// One page, written apart from the stores under test, as the reference's tests do.
fn page(mut items: Vec<SummaryShape>, query: &ListQueryShape) -> Result<Page, BoxError> {
    let invalid = || -> BoxError { LugosError::config("reference store: invalid query").into() };
    if query.limit == 0 || query.limit > 1_000 {
        return Err(invalid());
    }
    let after = match &query.cursor {
        None => None,
        Some(cursor) => {
            let (at, id) = cursor.split_once(':').ok_or_else(invalid)?;
            Some((at.parse::<u64>().map_err(|_| invalid())?, id.to_owned()))
        }
    };
    items.retain(|item| {
        query.labels.iter().all(|(key, value)| item.labels.get(key) == Some(value))
            && query.updated_before.is_none_or(|time| item.updated_at < time)
            && query.updated_after.is_none_or(|time| item.updated_at >= time)
            && query
                .status
                .as_ref()
                .is_none_or(|kept| item.status.is_some_and(|s| kept.contains(&s)))
    });
    items.sort_by(|a, b| a.updated_at.cmp(&b.updated_at).then_with(|| a.id.cmp(&b.id)));
    if let Some((time, id)) = after {
        items.retain(|item| item.updated_at > time || (item.updated_at == time && item.id > id));
    }
    let more = items.len() > query.limit;
    items.truncate(query.limit);
    let cursor = if more {
        items.last().map(|last| format!("{}:{}", last.updated_at, last.id))
    } else {
        None
    };
    Ok(Page { items, cursor })
}

fn check_prune(query: &PruneQueryShape) -> Result<(), BoxError> {
    match query.limit {
        Some(limit) if limit == 0 || limit > 1_000 => {
            Err(LugosError::config("reference store: invalid limit").into())
        }
        _ => Ok(()),
    }
}

fn summaries<V>(rows: Vec<Row<V>>, status: impl Fn(&V) -> Option<RunStatus>) -> Vec<SummaryShape> {
    rows.into_iter()
        .map(|row| SummaryShape {
            status: status(&row.value),
            id: row.id,
            updated_at: row.updated_at,
            labels: row.labels,
        })
        .collect()
}

/// `value` read as another type of the same JSON form.
fn cast<T: Serialize, U: DeserializeOwned>(value: T) -> U {
    serde_json::from_value(serde_json::to_value(value).unwrap()).unwrap()
}

/// The fields of a run write.
type Parts<S> = (
    Option<S>,
    Option<RunStatus>,
    Option<lugos_core::RunEnd>,
    Option<lugos_core::JournalEntry>,
    Option<u64>,
);

/// The passage between a state slot's record types and the generic ones.
pub trait Slot: StateSlot {
    fn record_of(record: Self::Record) -> RunRecordOf<Self>;
    fn record(record: RunRecordOf<Self>) -> Self::Record;
    fn parts(write: Self::Write) -> Parts<Self>;
    fn acquired(acquired: AcquiredOf<Self>) -> Self::Acquired;
    fn stored(stored: StoredRunOf<Self>) -> Self::Stored;
    fn claim(claim: RunClaimOf<Self>) -> Self::Claim;
}

impl Slot for SerializedRunState {
    fn record_of(record: RunRecord) -> RunRecordOf<Self> {
        cast(record)
    }
    fn record(record: RunRecordOf<Self>) -> RunRecord {
        cast(record)
    }
    fn parts(write: RunWrite) -> Parts<Self> {
        (write.state, write.status, write.end, write.entry, write.expires_at)
    }
    fn acquired(acquired: AcquiredOf<Self>) -> Acquired {
        match acquired {
            AcquiredOf::Ok(record) => Acquired::Ok(Self::record(record)),
            AcquiredOf::Conflict(record) => Acquired::Conflict(Self::record(record)),
            AcquiredOf::Missing => Acquired::Missing,
        }
    }
    fn stored(stored: StoredRunOf<Self>) -> StoredRun {
        StoredRun { state: stored.state, version: stored.version, claimed: stored.claimed }
    }
    fn claim(claim: RunClaimOf<Self>) -> RunClaim {
        match claim {
            RunClaimOf::Ok(run) => RunClaim::Ok(Self::stored(run)),
            RunClaimOf::Conflict(run) => RunClaim::Conflict(Self::stored(run)),
            RunClaimOf::Missing => RunClaim::Missing,
        }
    }
}

impl Slot for Value {
    fn record_of(record: Self::Record) -> RunRecordOf<Self> {
        record
    }
    fn record(record: RunRecordOf<Self>) -> Self::Record {
        record
    }
    fn parts(write: Self::Write) -> Parts<Self> {
        (write.state, write.status, write.end, write.entry, write.expires_at)
    }
    fn acquired(acquired: AcquiredOf<Self>) -> Self::Acquired {
        acquired
    }
    fn stored(stored: StoredRunOf<Self>) -> Self::Stored {
        stored
    }
    fn claim(claim: RunClaimOf<Self>) -> Self::Claim {
        claim
    }
}

/// The passage between an ask slot's record types and the generic ones.
pub trait Ask: AskSlot {
    fn record_of(record: Self::Record) -> ApprovalRecordOf<Self>;
    fn record(record: ApprovalRecordOf<Self>) -> Self::Record;
    fn write(write: ApprovalWriteOf<Self>) -> Self::Write;
}

impl Ask for Elicitation {
    fn record_of(record: ApprovalRecord) -> ApprovalRecordOf<Self> {
        cast(record)
    }
    fn record(record: ApprovalRecordOf<Self>) -> ApprovalRecord {
        cast(record)
    }
    fn write(write: ApprovalWriteOf<Self>) -> ApprovalWrite {
        match write {
            ApprovalWriteOf::Ok(record) => ApprovalWrite::Ok(Self::record(record)),
            ApprovalWriteOf::Conflict(record) => ApprovalWrite::Conflict(Self::record(record)),
        }
    }
}

impl Ask for Value {
    fn record_of(record: Self::Record) -> ApprovalRecordOf<Self> {
        record
    }
    fn record(record: ApprovalRecordOf<Self>) -> Self::Record {
        record
    }
    fn write(write: ApprovalWriteOf<Self>) -> Self::Write {
        write
    }
}

/// A managed run store following every rule of the port and of ADR 0017, whose state slot holds
/// `S`.
pub struct ReferenceRunStore<S = SerializedRunState>(Tables<RunRecordOf<S>>);

pub fn reference_run_store(clock: Arc<dyn Clock>) -> ReferenceRunStore {
    ReferenceRunStore(Tables::new(clock))
}

/// A reference run store whose state slot holds any JSON.
pub fn opaque_run_store(clock: Arc<dyn Clock>) -> ReferenceRunStore<Value> {
    ReferenceRunStore(Tables::new(clock))
}

impl<S: Slot> ReferenceRunStore<S> {
    fn summaries(&self, scope: &ScopeShape) -> Result<Vec<SummaryShape>, BoxError> {
        Ok(summaries(self.0.rows(scope)?, |record| Some(record.status)))
    }
}

impl<S: Slot> LifecycleShape for ReferenceRunStore<S> {
    fn delete<'a>(&'a self, id: &'a str, scope: &'a ScopeShape) -> Out<'a, Deleted> {
        done(self.0.delete(id, scope).map(|held| if held { Deleted::Ok } else { Deleted::Missing }))
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<String>> {
        done((|| {
            check_prune(query)?;
            let kept = query.status.clone().unwrap_or(vec![RunStatus::Ended]);
            let deleted: Vec<String> = self
                .summaries(scope)?
                .into_iter()
                .filter(|item| item.updated_at < query.before)
                .filter(|item| {
                    item.status.is_some_and(|s| s != RunStatus::Running && kept.contains(&s))
                })
                .take(query.limit.unwrap_or(usize::MAX))
                .map(|item| item.id)
                .collect();
            for id in &deleted {
                self.0.delete(id, scope)?;
            }
            Ok(deleted)
        })())
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape, scope: &'a ScopeShape) -> Out<'a, Page> {
        done(self.summaries(scope).and_then(|items| page(items, query)))
    }
}

impl<S: Slot> ManagedRunStoreShape<S> for ReferenceRunStore<S> {
    fn create<'a>(&'a self, record: S::Record, scope: &'a ScopeShape) -> Out<'a, Created> {
        let record = S::record_of(record);
        done((|| {
            if self.0.get(&record.run_id, scope)?.is_some() {
                return Ok(Created::Conflict);
            }
            self.0.set(&record.run_id.clone(), record, scope)?;
            Ok(Created::Ok)
        })())
    }

    fn load<'a>(&'a self, run_id: &'a str, scope: &'a ScopeShape) -> Out<'a, Option<S::Record>> {
        done(self.0.get(run_id, scope).map(|record| record.map(S::record)))
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
        scope: &'a ScopeShape,
    ) -> Out<'a, S::Acquired> {
        done((|| {
            let Some(mut record) = self.0.get(run_id, scope)? else {
                return Ok(S::acquired(AcquiredOf::Missing));
            };
            let held = record.lease.as_ref().is_some_and(|held| now < held.expires_at);
            if record.version != version || record.status == RunStatus::Ended || held {
                return Ok(S::acquired(AcquiredOf::Conflict(record)));
            }
            record.version = version + 1;
            record.lease = Some(lease);
            record.status = RunStatus::Running;
            self.0.set(run_id, record.clone(), scope)?;
            Ok(S::acquired(AcquiredOf::Ok(record)))
        })())
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: S::Write,
        scope: &'a ScopeShape,
    ) -> Out<'a, Written> {
        let (state, status, end, entry, expires_at) = S::parts(update);
        done((|| {
            let Some(mut record) = self.0.get(run_id, scope)? else { return Ok(Written::Lost) };
            let owned = record.lease.as_ref().is_some_and(|held| held.owner == lease.owner);
            if record.status == RunStatus::Ended || !owned || record.version != lease.version {
                return Ok(Written::Lost);
            }
            if let Some(state) = state {
                record.state = state;
            }
            record.status = status.unwrap_or(record.status);
            if end.is_some() {
                record.end = end;
            }
            if let Some(entry) = entry {
                record.journal.retain(|kept| kept.key != entry.key);
                record.journal.push(entry);
            }
            record.lease =
                expires_at.map(|expires_at| RecordLease { owner: lease.owner, expires_at });
            self.0.set(run_id, record, scope)?;
            Ok(Written::Ok)
        })())
    }
}

/// A managed approval store following every rule of the port and of ADR 0017; a lenient one
/// lets `put` accept the empty tenant, as the unscoped partition.
pub struct ReferenceApprovalStore<S = SerializedRunState, A = Elicitation> {
    runs: Tables<StoredRunOf<S>>,
    records: Tables<ApprovalRecordOf<A>>,
    lenient: bool,
}

pub fn reference_approval_store(clock: Arc<dyn Clock>) -> ReferenceApprovalStore {
    ReferenceApprovalStore {
        runs: Tables::new(clock.clone()),
        records: Tables::new(clock),
        lenient: false,
    }
}

/// A reference approval store whose state and ask slots hold any JSON.
pub fn opaque_approval_store(clock: Arc<dyn Clock>) -> ReferenceApprovalStore<Value, Value> {
    ReferenceApprovalStore {
        runs: Tables::new(clock.clone()),
        records: Tables::new(clock),
        lenient: false,
    }
}

pub fn lenient_approval_store(clock: Arc<dyn Clock>) -> ReferenceApprovalStore {
    ReferenceApprovalStore { lenient: true, ..reference_approval_store(clock) }
}

impl<S: Slot, A: Ask> ReferenceApprovalStore<S, A> {
    fn for_run(
        &self,
        run_id: &str,
        scope: &ScopeShape,
    ) -> Result<Vec<ApprovalRecordOf<A>>, BoxError> {
        let rows = self.records.rows(scope)?;
        Ok(rows
            .into_iter()
            .map(|row| row.value)
            .filter(|record| record.record.run_id == run_id)
            .collect())
    }

    fn units(&self, scope: &ScopeShape) -> Result<Vec<SummaryShape>, BoxError> {
        let mut units = summaries(self.runs.rows(scope)?, |_| None);
        for row in self.records.rows(scope)? {
            let run_id = row.value.record.run_id.clone();
            match units.iter_mut().find(|unit| unit.id == run_id) {
                Some(unit) => unit.updated_at = unit.updated_at.max(row.updated_at),
                None => units.push(SummaryShape {
                    id: run_id,
                    updated_at: row.updated_at,
                    labels: row.labels,
                    status: None,
                }),
            }
        }
        Ok(units)
    }

    fn remove(&self, run_id: &str, scope: &ScopeShape) -> Result<bool, BoxError> {
        let records = self.for_run(run_id, scope)?;
        let stored = self.runs.delete(run_id, scope)?;
        for record in &records {
            self.records.delete(&record.record.request_id, scope)?;
        }
        Ok(stored || !records.is_empty())
    }
}

impl<S: Slot, A: Ask> LifecycleShape for ReferenceApprovalStore<S, A> {
    fn delete<'a>(&'a self, id: &'a str, scope: &'a ScopeShape) -> Out<'a, Deleted> {
        done(self.remove(id, scope).map(|held| if held { Deleted::Ok } else { Deleted::Missing }))
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<String>> {
        done((|| {
            check_prune(query)?;
            let mut deleted = Vec::new();
            for unit in self.units(scope)? {
                let answerable = self.for_run(&unit.id, scope)?.iter().any(|record| {
                    record.record.status == ApprovalStatus::Pending
                        && record.record.expires_at > query.before
                });
                let stored = self.runs.get(&unit.id, scope)?.is_some();
                if unit.updated_at < query.before && stored && !answerable {
                    deleted.push(unit.id);
                }
            }
            deleted.truncate(query.limit.unwrap_or(usize::MAX));
            for id in &deleted {
                self.remove(id, scope)?;
            }
            Ok(deleted)
        })())
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape, scope: &'a ScopeShape) -> Out<'a, Page> {
        done(self.units(scope).and_then(|units| page(units, query)))
    }
}

impl<S: Slot, A: Ask> ManagedApprovalStoreShape<S, A> for ReferenceApprovalStore<S, A> {
    fn save_run<'a>(&'a self, run_id: &'a str, state: S, scope: &'a ScopeShape) -> Out<'a, ()> {
        done((|| {
            let version = self.runs.get(run_id, scope)?.map_or(0, |run| run.version) + 1;
            self.runs.set(run_id, StoredRunOf { state, version, claimed: false }, scope)
        })())
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<S::Stored>> {
        done(self.runs.get(run_id, scope).map(|run| run.map(S::stored)))
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        scope: &'a ScopeShape,
    ) -> Out<'a, S::Claim> {
        done((|| {
            let Some(mut run) = self.runs.get(run_id, scope)? else {
                return Ok(S::claim(RunClaimOf::Missing));
            };
            if run.claimed || run.version != version {
                return Ok(S::claim(RunClaimOf::Conflict(run)));
            }
            run.claimed = true;
            self.runs.set(run_id, run.clone(), scope)?;
            Ok(S::claim(RunClaimOf::Ok(run)))
        })())
    }

    fn put<'a>(&'a self, record: A::Record, scope: &'a ScopeShape) -> Out<'a, A::Write> {
        let record = A::record_of(record);
        let lenient = ScopeShape::default();
        let scope =
            if self.lenient && scope.tenant.as_deref() == Some("") { &lenient } else { scope };
        done((|| {
            if let Some(stored) = self.records.get(&record.record.request_id, scope)? {
                return Ok(A::write(ApprovalWriteOf::Conflict(stored)));
            }
            self.records.set(&record.record.request_id.clone(), record.clone(), scope)?;
            Ok(A::write(ApprovalWriteOf::Ok(record)))
        })())
    }

    fn get<'a>(&'a self, request_id: &'a str, scope: &'a ScopeShape) -> Out<'a, Option<A::Record>> {
        done(self.records.get(request_id, scope).map(|record| record.map(A::record)))
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<A::Write>> {
        done((|| {
            let Some(mut of) = self.records.get(request_id, scope)? else { return Ok(None) };
            if of.record.version != version {
                return Ok(Some(A::write(ApprovalWriteOf::Conflict(of))));
            }
            let record = &mut of.record;
            record.status = update.status;
            record.answered_by = update.answered_by.or(record.answered_by.take());
            record.answered_at = update.answered_at.or(record.answered_at);
            record.reason = update.reason.or(record.reason.take());
            record.edited_input = update.edited_input.or(record.edited_input.take());
            record.content = update.content.or(record.content.take());
            record.action = update.action.or(record.action);
            record.version = version + 1;
            self.records.set(request_id, of.clone(), scope)?;
            Ok(Some(A::write(ApprovalWriteOf::Ok(of))))
        })())
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<A::Record>> {
        done(self.records.rows(scope).map(|rows| {
            let mut pending: Vec<ApprovalRecordOf<A>> = rows
                .into_iter()
                .map(|row| row.value)
                .filter(|record| record.record.status == ApprovalStatus::Pending)
                .filter(|record| {
                    assignee.is_none_or(|who| record.record.assignees.iter().any(|a| a == who))
                })
                .collect();
            pending.sort_by_key(|record| record.record.created_at);
            pending.into_iter().map(A::record).collect()
        }))
    }

    fn for_run<'a>(&'a self, run_id: &'a str, scope: &'a ScopeShape) -> Out<'a, Vec<A::Record>> {
        done(
            self.for_run(run_id, scope).map(|records| records.into_iter().map(A::record).collect()),
        )
    }
}

/// The rule a planted conversation store breaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Plant {
    /// Follows every rule.
    None,
    /// `delete` keeps the unit and answers ok.
    DeleteKeeps,
    /// `prune` deletes whatever its cut.
    PruneIgnoresBefore,
    /// `list` ignores the cursor.
    ListIgnoresCursor,
    /// Every method acts on the unscoped partition.
    IgnoresScope,
}

/// A memory conversation store with one rule broken.
pub struct PlantedConversations {
    inner: MemoryConversationStore,
    plant: Plant,
    unscoped: ScopeShape,
}

pub fn planted_conversations(
    plant: Plant,
) -> impl Fn(Arc<dyn Clock>) -> PlantedConversations + Send + Sync + 'static {
    move |clock| PlantedConversations {
        inner: managed_memory_conversation_store(clock),
        plant,
        unscoped: ScopeShape::default(),
    }
}

impl PlantedConversations {
    fn scope<'a>(&'a self, scope: &'a ScopeShape) -> &'a ScopeShape {
        if self.plant == Plant::IgnoresScope { &self.unscoped } else { scope }
    }
}

impl LifecycleShape for PlantedConversations {
    fn delete<'a>(&'a self, id: &'a str, scope: &'a ScopeShape) -> Out<'a, Deleted> {
        if self.plant == Plant::DeleteKeeps {
            return done(Ok(Deleted::Ok));
        }
        self.inner.delete(id, self.scope(scope))
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<String>> {
        if self.plant == Plant::PruneIgnoresBefore {
            let mut far = query.clone();
            far.before = 1_000_000_000_000_000;
            return async move { self.inner.prune(&far, scope).await }.boxed();
        }
        self.inner.prune(query, self.scope(scope))
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape, scope: &'a ScopeShape) -> Out<'a, Page> {
        if self.plant == Plant::ListIgnoresCursor {
            let mut first = query.clone();
            first.cursor = None;
            return async move { self.inner.list(&first, scope).await }.boxed();
        }
        self.inner.list(query, self.scope(scope))
    }
}

impl ManagedConversationStoreShape for PlantedConversations {
    fn load<'a>(
        &'a self,
        id: &'a str,
        last: usize,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<ConversationExchange>> {
        ManagedConversationStoreShape::load(&self.inner, id, last, self.scope(scope))
    }

    fn append<'a>(
        &'a self,
        id: &'a str,
        exchange: ConversationExchange,
        scope: &'a ScopeShape,
    ) -> Out<'a, ()> {
        ManagedConversationStoreShape::append(&self.inner, id, exchange, self.scope(scope))
    }
}
