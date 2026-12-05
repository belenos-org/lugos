// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Reference managed run and approval stores written for the tests of the lifecycle contracts
//! (ADR 0017, sections 3 to 5), and a memory conversation store with one rule broken. The memory
//! run and approval stores that ship are `lugos-hitl`'s, which runs the same contracts.

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{
    Acquired, ApprovalRecord, ApprovalStatus, ApprovalUpdate, ApprovalWrite, BoxError, Clock,
    ConversationExchange, Created, Lease, LugosError, RecordLease, RunClaim, RunRecord, RunStatus,
    RunWrite, SerializedRunState, StoredRun, Written,
};
use lugos_testing::{
    Deleted, LabelsShape, LifecycleShape, ListQueryShape, ManagedApprovalStoreShape,
    ManagedConversationStoreShape, ManagedRunStoreShape, MemoryConversationStore, Page,
    PruneQueryShape, ScopeShape, SummaryShape, managed_memory_conversation_store,
};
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

/// A managed run store following every rule of the port and of ADR 0017.
pub struct ReferenceRunStore(Tables<RunRecord>);

pub fn reference_run_store(clock: Arc<dyn Clock>) -> ReferenceRunStore {
    ReferenceRunStore(Tables::new(clock))
}

impl ReferenceRunStore {
    fn summaries(&self, scope: &ScopeShape) -> Result<Vec<SummaryShape>, BoxError> {
        Ok(summaries(self.0.rows(scope)?, |record| Some(record.status)))
    }
}

impl LifecycleShape for ReferenceRunStore {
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

impl ManagedRunStoreShape for ReferenceRunStore {
    fn create<'a>(&'a self, record: RunRecord, scope: &'a ScopeShape) -> Out<'a, Created> {
        done((|| {
            if self.0.get(&record.run_id, scope)?.is_some() {
                return Ok(Created::Conflict);
            }
            self.0.set(&record.run_id.clone(), record, scope)?;
            Ok(Created::Ok)
        })())
    }

    fn load<'a>(&'a self, run_id: &'a str, scope: &'a ScopeShape) -> Out<'a, Option<RunRecord>> {
        done(self.0.get(run_id, scope))
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
        scope: &'a ScopeShape,
    ) -> Out<'a, Acquired> {
        done((|| {
            let Some(mut record) = self.0.get(run_id, scope)? else { return Ok(Acquired::Missing) };
            let held = record.lease.as_ref().is_some_and(|held| now < held.expires_at);
            if record.version != version || record.status == RunStatus::Ended || held {
                return Ok(Acquired::Conflict(record));
            }
            record.version = version + 1;
            record.lease = Some(lease);
            record.status = RunStatus::Running;
            self.0.set(run_id, record.clone(), scope)?;
            Ok(Acquired::Ok(record))
        })())
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
        scope: &'a ScopeShape,
    ) -> Out<'a, Written> {
        done((|| {
            let Some(mut record) = self.0.get(run_id, scope)? else { return Ok(Written::Lost) };
            let owned = record.lease.as_ref().is_some_and(|held| held.owner == lease.owner);
            if record.status == RunStatus::Ended || !owned || record.version != lease.version {
                return Ok(Written::Lost);
            }
            if let Some(state) = update.state {
                record.state = state;
            }
            record.status = update.status.unwrap_or(record.status);
            if update.end.is_some() {
                record.end = update.end;
            }
            if let Some(entry) = update.entry {
                record.journal.retain(|kept| kept.key != entry.key);
                record.journal.push(entry);
            }
            record.lease =
                update.expires_at.map(|expires_at| RecordLease { owner: lease.owner, expires_at });
            self.0.set(run_id, record, scope)?;
            Ok(Written::Ok)
        })())
    }
}

/// A managed approval store following every rule of the port and of ADR 0017; a lenient one
/// lets `put` accept the empty tenant, as the unscoped partition.
pub struct ReferenceApprovalStore {
    runs: Tables<StoredRun>,
    records: Tables<ApprovalRecord>,
    lenient: bool,
}

pub fn reference_approval_store(clock: Arc<dyn Clock>) -> ReferenceApprovalStore {
    ReferenceApprovalStore {
        runs: Tables::new(clock.clone()),
        records: Tables::new(clock),
        lenient: false,
    }
}

pub fn lenient_approval_store(clock: Arc<dyn Clock>) -> ReferenceApprovalStore {
    ReferenceApprovalStore { lenient: true, ..reference_approval_store(clock) }
}

impl ReferenceApprovalStore {
    fn for_run(&self, run_id: &str, scope: &ScopeShape) -> Result<Vec<ApprovalRecord>, BoxError> {
        let rows = self.records.rows(scope)?;
        Ok(rows.into_iter().map(|row| row.value).filter(|record| record.run_id == run_id).collect())
    }

    fn units(&self, scope: &ScopeShape) -> Result<Vec<SummaryShape>, BoxError> {
        let mut units = summaries(self.runs.rows(scope)?, |_| None);
        for row in self.records.rows(scope)? {
            let run_id = row.value.run_id.clone();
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
            self.records.delete(&record.request_id, scope)?;
        }
        Ok(stored || !records.is_empty())
    }
}

impl LifecycleShape for ReferenceApprovalStore {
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
                    record.status == ApprovalStatus::Pending && record.expires_at > query.before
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

impl ManagedApprovalStoreShape for ReferenceApprovalStore {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
        scope: &'a ScopeShape,
    ) -> Out<'a, ()> {
        done((|| {
            let version = self.runs.get(run_id, scope)?.map_or(0, |run| run.version) + 1;
            self.runs.set(run_id, StoredRun { state, version, claimed: false }, scope)
        })())
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<StoredRun>> {
        done(self.runs.get(run_id, scope))
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        scope: &'a ScopeShape,
    ) -> Out<'a, RunClaim> {
        done((|| {
            let Some(mut run) = self.runs.get(run_id, scope)? else { return Ok(RunClaim::Missing) };
            if run.claimed || run.version != version {
                return Ok(RunClaim::Conflict(run));
            }
            run.claimed = true;
            self.runs.set(run_id, run.clone(), scope)?;
            Ok(RunClaim::Ok(run))
        })())
    }

    fn put<'a>(&'a self, record: ApprovalRecord, scope: &'a ScopeShape) -> Out<'a, ApprovalWrite> {
        let lenient = ScopeShape::default();
        let scope =
            if self.lenient && scope.tenant.as_deref() == Some("") { &lenient } else { scope };
        done((|| {
            if let Some(stored) = self.records.get(&record.request_id, scope)? {
                return Ok(ApprovalWrite::Conflict(stored));
            }
            self.records.set(&record.request_id.clone(), record.clone(), scope)?;
            Ok(ApprovalWrite::Ok(record))
        })())
    }

    fn get<'a>(
        &'a self,
        request_id: &'a str,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<ApprovalRecord>> {
        done(self.records.get(request_id, scope))
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<ApprovalWrite>> {
        done((|| {
            let Some(mut record) = self.records.get(request_id, scope)? else { return Ok(None) };
            if record.version != version {
                return Ok(Some(ApprovalWrite::Conflict(record)));
            }
            record.status = update.status;
            record.answered_by = update.answered_by.or(record.answered_by);
            record.answered_at = update.answered_at.or(record.answered_at);
            record.reason = update.reason.or(record.reason);
            record.edited_input = update.edited_input.or(record.edited_input);
            record.content = update.content.or(record.content);
            record.action = update.action.or(record.action);
            record.version = version + 1;
            self.records.set(request_id, record.clone(), scope)?;
            Ok(Some(ApprovalWrite::Ok(record)))
        })())
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<ApprovalRecord>> {
        done(self.records.rows(scope).map(|rows| {
            let mut pending: Vec<ApprovalRecord> = rows
                .into_iter()
                .map(|row| row.value)
                .filter(|record| record.status == ApprovalStatus::Pending)
                .filter(|record| {
                    assignee.is_none_or(|who| record.assignees.iter().any(|a| a == who))
                })
                .collect();
            pending.sort_by_key(|record| record.created_at);
            pending
        }))
    }

    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<ApprovalRecord>> {
        done(self.for_run(run_id, scope))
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
