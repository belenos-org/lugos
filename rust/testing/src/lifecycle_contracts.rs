// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Runner-agnostic contract suites of managed stores (ADR 0017, sections 3 to 5): deletion,
//! pruning, listing and tenant isolation, one shared set of cases over a fixture per kind. Cases
//! fail with a text naming the broken rule; records are written in the reference's JSON form.

use crate::approval_contract::request;
use crate::contracts::{ContractCase, same};
use crate::managed::{
    ApprovalRecordOf, ApprovalWriteOf, Deleted, LifecycleShape, ListQueryShape,
    ManagedApprovalStoreShape, ManagedConversationStoreShape, ManagedRunStoreShape,
    PruneQueryShape, RunClaimOf, RunWriteOf, ScopeShape, SummaryShape,
};
use crate::store_contracts::{from_json, run_state, text};
use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    Acquired, ApprovalStatus, ApprovalUpdate, ApprovalWrite, Clock, ConversationExchange, Created,
    Lease, RecordLease, RunClaim, RunRecord, RunStatus, RunWrite, Written,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

type Out<'a, T> = BoxFuture<'a, Result<T, String>>;
type Make<S> = Arc<dyn Fn(Arc<dyn Clock>) -> S + Send + Sync>;
type Body<S> = fn(Arc<Kit<S>>) -> Out<'static, ()>;

const FAR: u64 = 1_000_000_000_000;
const RUN_STATUSES: [RunStatus; 3] = [RunStatus::Ended, RunStatus::Interrupted, RunStatus::Running];

/// A clock the case moves with `at`.
struct Moving(AtomicU64);

impl Clock for Moving {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

impl Moving {
    fn at(&self, time: u64) -> u64 {
        self.0.store(time, Ordering::SeqCst);
        time
    }
}

/// Claims unit `id` under a scope; the outcome's kind.
type ClaimFn<S> = for<'a> fn(&'a S, &'a str, &'a ScopeShape) -> Out<'a, String>;

/// How the shared cases write and read one unit of a store kind, and the store factory.
struct Kit<S> {
    make: Make<S>,
    /// Writes unit `id`, holding `mark`, through every write method; `variant` picks a status.
    write: for<'a> fn(&'a S, &'a str, &'a str, &'a ScopeShape, usize) -> Out<'a, ()>,
    /// Reads unit `id` through every read method.
    read: for<'a> fn(&'a S, &'a str, &'a ScopeShape) -> Out<'a, String>,
    /// Claims unit `id` (`acquire`, `claim_run`); the outcome's kind.
    claim: Option<ClaimFn<S>>,
    /// Calls each method of the port under `scope`; the names of those that did not fail.
    accepted: for<'a> fn(&'a S, &'a ScopeShape) -> BoxFuture<'a, Vec<&'static str>>,
    /// Whether summaries carry a run status.
    statuses: bool,
}

impl<S> Kit<S> {
    /// A store built with a clock at 0, which the case moves.
    fn fresh(&self) -> (S, Arc<Moving>) {
        let clock = Arc::new(Moving(AtomicU64::new(0)));
        ((self.make)(clock.clone()), clock)
    }
}

fn ok(what: &str, outcome: bool) -> Result<(), String> {
    if outcome { Ok(()) } else { Err(format!("{what} did not give ok")) }
}

fn tenant(name: &str) -> ScopeShape {
    ScopeShape::tenant(name)
}

/// Every summary of a scope, page after page.
async fn list_all<S: LifecycleShape>(
    store: &S,
    scope: &ScopeShape,
) -> Result<Vec<SummaryShape>, String> {
    let mut items = Vec::new();
    let mut query = ListQueryShape::new(1_000);
    loop {
        let page = store.list(&query, scope).await.map_err(text)?;
        items.extend(page.items);
        match page.cursor {
            Some(cursor) => query.cursor = Some(cursor),
            None => return Ok(items),
        }
    }
}

async fn ids<S: LifecycleShape>(store: &S, scope: &ScopeShape) -> Result<Vec<String>, String> {
    Ok(list_all(store, scope).await?.into_iter().map(|item| item.id).collect())
}

fn sorted(mut values: Vec<String>) -> Vec<String> {
    values.sort();
    values
}

fn names(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

fn ids_of(items: &[SummaryShape]) -> Vec<String> {
    items.iter().map(|item| item.id.clone()).collect()
}

async fn prune<S: LifecycleShape>(
    store: &S,
    query: PruneQueryShape,
    scope: &ScopeShape,
) -> Result<Vec<String>, String> {
    store.prune(&query, scope).await.map_err(text)
}

fn limited(before: u64, limit: usize) -> PruneQueryShape {
    let mut query = PruneQueryShape::new(before);
    query.limit = Some(limit);
    query
}

async fn delete_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock) = kit.fresh();
    let none = ScopeShape::default();
    clock.at(100);
    (kit.write)(&store, "a", "a", &none, 0).await?;
    (kit.write)(&store, "b", "b", &none, 0).await?;
    let absent = (kit.read)(&store, "never-written", &none).await?;
    let other = (kit.read)(&store, "b", &none).await?;
    same("delete", &store.delete("a", &none).await.map_err(text)?, &Deleted::Ok)?;
    same("second delete", &store.delete("a", &none).await.map_err(text)?, &Deleted::Missing)?;
    same("reads of the deleted unit", &(kit.read)(&store, "a", &none).await?, &absent)?;
    same("reads of the other unit", &(kit.read)(&store, "b", &none).await?, &other)?;
    same("listed ids", &ids(&store, &none).await?, &names(&["b"]))
}

async fn prune_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock) = kit.fresh();
    let none = ScopeShape::default();
    clock.at(100);
    (kit.write)(&store, "a", "a", &none, 0).await?;
    (kit.write)(&store, "b", "b", &none, 0).await?;
    clock.at(300);
    (kit.write)(&store, "c", "c", &none, 0).await?;
    let deleted = prune(&store, PruneQueryShape::new(200), &none).await?;
    same("deleted ids", &sorted(deleted), &names(&["a", "b"]))?;
    same("ids left", &ids(&store, &none).await?, &names(&["c"]))?;
    same("second prune", &prune(&store, PruneQueryShape::new(200), &none).await?, &vec![])
}

async fn prune_limit_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock) = kit.fresh();
    let none = ScopeShape::default();
    clock.at(100);
    for id in ["a", "b", "c"] {
        (kit.write)(&store, id, id, &none, 0).await?;
    }
    let mut deleted = Vec::new();
    for _ in 0..3 {
        let page = prune(&store, limited(200, 1), &none).await?;
        if page.len() != 1 {
            return Err(format!("prune with limit 1 deleted {page:?}"));
        }
        deleted.extend(page);
    }
    same("deleted ids", &sorted(deleted), &names(&["a", "b", "c"]))?;
    same("fourth prune", &prune(&store, limited(200, 1), &none).await?, &vec![])
}

/// 25 units at distinct and equal times, 10 labelled `subject: u1`; their summaries in order.
async fn twenty_five<S: LifecycleShape>(
    kit: &Kit<S>,
) -> Result<(S, Arc<Moving>, Vec<SummaryShape>), String> {
    let (store, clock) = kit.fresh();
    let mut expected = Vec::new();
    for index in 0..25_u64 {
        let id = format!("r{:02}", 24 - index);
        let updated_at = clock.at(100 + 10 * (index / 3));
        let scope = if index % 5 < 2 {
            ScopeShape::default().with_labels([("subject", "u1")])
        } else {
            ScopeShape::default()
        };
        let variant = usize::try_from(index).unwrap_or_default();
        (kit.write)(&store, &id, &id, &scope, variant).await?;
        let status = kit.statuses.then(|| RUN_STATUSES[variant % 3]);
        expected.push(SummaryShape { id, updated_at, labels: scope.labels, status });
    }
    expected.sort_by(|a, b| (a.updated_at, &a.id).cmp(&(b.updated_at, &b.id)));
    Ok((store, clock, expected))
}

async fn list_pages_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, _, expected) = twenty_five(&kit).await?;
    let none = ScopeShape::default();
    let mut pages: Vec<Vec<SummaryShape>> = Vec::new();
    let mut query = ListQueryShape::new(7);
    loop {
        let page = store.list(&query, &none).await.map_err(text)?;
        pages.push(page.items);
        query.cursor = page.cursor;
        if query.cursor.is_none() || pages.len() >= 10 {
            break;
        }
    }
    let sizes: Vec<usize> = pages.iter().map(Vec::len).collect();
    same("page sizes", &sizes, &vec![7, 7, 7, 4])?;
    let flat: Vec<SummaryShape> = pages.into_iter().flatten().collect();
    for item in &flat {
        same(&format!("run status of {}", item.id), &item.status.is_some(), &kit.statuses)?;
    }
    same("summaries", &flat, &expected)
}

type Keep = fn(&SummaryShape) -> bool;

fn filter(query: impl FnOnce(&mut ListQueryShape), keep: Keep) -> (ListQueryShape, Keep) {
    let mut list = ListQueryShape::new(1_000);
    query(&mut list);
    (list, keep)
}

async fn list_filters_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, _, expected) = twenty_five(&kit).await?;
    let mut filters = vec![
        filter(
            |query| query.labels = [("subject".to_owned(), "u1".to_owned())].into(),
            |item| item.labels.get("subject").is_some_and(|s| s == "u1"),
        ),
        filter(|query| query.updated_before = Some(130), |item| item.updated_at < 130),
        filter(|query| query.updated_after = Some(130), |item| item.updated_at >= 130),
    ];
    if kit.statuses {
        filters.push(filter(
            |query| query.status = Some(vec![RunStatus::Interrupted]),
            |item| item.status == Some(RunStatus::Interrupted),
        ));
        filters.push(filter(
            |query| query.status = Some(vec![RunStatus::Ended, RunStatus::Running]),
            |item| item.status != Some(RunStatus::Interrupted),
        ));
    }
    for (query, keep) in filters {
        let page = store.list(&query, &ScopeShape::default()).await.map_err(text)?;
        let kept: Vec<SummaryShape> = expected.iter().filter(|item| keep(item)).cloned().collect();
        same(&format!("ids for {query:?}"), &ids_of(&page.items), &ids_of(&kept))?;
    }
    Ok(())
}

async fn list_traversal_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock, expected) = twenty_five(&kit).await?;
    let none = ScopeShape::default();
    let first = store.list(&ListQueryShape::new(7), &none).await.map_err(text)?;
    clock.at(1_000);
    (kit.write)(&store, "new", "new", &none, 0).await?;
    let mut seen = ids_of(&first.items);
    let mut query = ListQueryShape::new(7);
    query.cursor = first.cursor;
    while query.cursor.is_some() && seen.len() < 100 {
        let page = store.list(&query, &none).await.map_err(text)?;
        seen.extend(ids_of(&page.items));
        query.cursor = page.cursor;
    }
    let others: Vec<String> = seen.iter().filter(|id| *id != "new").cloned().collect();
    same("every other unit once", &sorted(others), &sorted(ids_of(&expected)))?;
    if seen.iter().any(|id| id == "new") {
        Ok(())
    } else {
        Err("the unit written during the traversal is missing".to_owned())
    }
}

async fn invalid_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock) = kit.fresh();
    let none = ScopeShape::default();
    clock.at(100);
    (kit.write)(&store, "a", "a", &none, 0).await?;
    let mut forged = ListQueryShape::new(7);
    forged.cursor = Some("forged".to_owned());
    for query in [ListQueryShape::new(0), ListQueryShape::new(1_001), forged] {
        if store.list(&query, &none).await.is_ok() {
            return Err(format!("list({query:?}) resolved instead of rejecting"));
        }
    }
    let query = limited(200, 0);
    if store.prune(&query, &none).await.is_ok() {
        return Err(format!("prune({query:?}) resolved instead of rejecting"));
    }
    same("ids after the invalid queries", &ids(&store, &none).await?, &names(&["a"]))
}

async fn isolation_reads_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock) = kit.fresh();
    clock.at(100);
    let none = ScopeShape::default();
    let absent = (kit.read)(&store, "never-written", &none).await?;
    let mut snapshots = Vec::new();
    for (name, scope) in [("B", tenant("B")), ("A", tenant("A")), ("none", none.clone())] {
        (kit.write)(&store, "x", name, &scope, 0).await?;
        let snapshot = (kit.read)(&store, "x", &scope).await?;
        snapshots.push((scope, snapshot));
    }
    (kit.write)(&store, "only-a", "A", &tenant("A"), 0).await?;
    for (scope, snapshot) in &snapshots {
        same(&format!("x under {scope:?}"), &(kit.read)(&store, "x", scope).await?, snapshot)?;
    }
    same("only-a under B", &(kit.read)(&store, "only-a", &tenant("B")).await?, &absent)?;
    same("only-a unscoped", &(kit.read)(&store, "only-a", &none).await?, &absent)?;
    if let Some(claim) = kit.claim {
        let claimed = claim(&store, "only-a", &tenant("B")).await?;
        same("a claim of only-a under B", &claimed.as_str(), &"missing")?;
    }
    Ok(())
}

/// The reads of B's units and of the unscoped ones, in the isolation case.
async fn others<S>(kit: &Kit<S>, store: &S) -> Result<Vec<String>, String> {
    let (b, none) = (tenant("B"), ScopeShape::default());
    Ok(vec![
        (kit.read)(store, "b1", &b).await?,
        (kit.read)(store, "p", &b).await?,
        (kit.read)(store, "n1", &none).await?,
        (kit.read)(store, "p", &none).await?,
    ])
}

async fn isolation_lifecycle_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock) = kit.fresh();
    clock.at(100);
    let (a, b, none) = (tenant("A"), tenant("B"), ScopeShape::default());
    for (id, scope) in [("a1", &a), ("b1", &b), ("n1", &none)] {
        (kit.write)(&store, id, id, scope, 0).await?;
        (kit.write)(&store, "p", id, scope, 0).await?;
    }
    let before = others(&kit, &store).await?;
    same("ids under A", &ids(&store, &a).await?, &names(&["a1", "p"]))?;
    same("unscoped ids", &ids(&store, &none).await?, &names(&["n1", "p"]))?;
    let deleted = store.delete("b1", &a).await.map_err(text)?;
    same("delete of B's unit under A", &deleted, &Deleted::Missing)?;
    // A delete that drops the tenant removes the unscoped `p` instead of A's.
    let deleted = store.delete("p", &a).await.map_err(text)?;
    same("delete of A's p", &deleted, &Deleted::Ok)?;
    same("ids under A after the delete", &ids(&store, &a).await?, &names(&["a1"]))?;
    same("units of B and unscoped after the delete", &others(&kit, &store).await?, &before)?;
    (kit.write)(&store, "p", "a1", &a, 0).await?;
    let pruned = prune(&store, PruneQueryShape::new(200), &a).await?;
    same("prune under A", &sorted(pruned), &names(&["a1", "p"]))?;
    same("ids of B", &ids(&store, &b).await?, &names(&["b1", "p"]))?;
    same("units of B and unscoped", &others(&kit, &store).await?, &before)
}

async fn empty_tenant_case<S: LifecycleShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock) = kit.fresh();
    clock.at(100);
    let empty = tenant("");
    // Every method alone: each call must reject.
    let mut accepted = (kit.accepted)(&store, &empty).await;
    if store.list(&ListQueryShape::new(1), &empty).await.is_ok() {
        accepted.push("list");
    }
    if store.prune(&PruneQueryShape::new(200), &empty).await.is_ok() {
        accepted.push("prune");
    }
    if store.delete("a", &empty).await.is_ok() {
        accepted.push("delete");
    }
    match accepted.as_slice() {
        [] => Ok(()),
        methods => Err(format!("{} resolved instead of rejecting", methods.join(", "))),
    }
}

/// The cases named in `bodies`, each run on `kit`.
fn cases<S: Send + Sync + 'static>(kit: Kit<S>, bodies: Vec<(&str, Body<S>)>) -> Vec<ContractCase> {
    let kit = Arc::new(kit);
    bodies
        .into_iter()
        .map(|(name, body)| {
            let kit = Arc::clone(&kit);
            ContractCase::new(name, move || body(Arc::clone(&kit)))
        })
        .collect()
}

/// The shared cases of the three lifecycle contracts.
fn shared<S: LifecycleShape + 'static>() -> Vec<(&'static str, Body<S>)> {
    vec![
        (
            "delete: gives ok, then missing; no method reads or lists the deleted unit, and the others are unchanged",
            |kit| delete_case(kit).boxed(),
        ),
        (
            "prune: deletes the units last written before `before` and returns their ids; a second identical prune deletes nothing",
            |kit| prune_case(kit).boxed(),
        ),
        ("prune: `limit` bounds the units one prune deletes", |kit| prune_limit_case(kit).boxed()),
        (
            "list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last page without a cursor, and each summary only id, updatedAt, labels and a run status",
            |kit| list_pages_case(kit).boxed(),
        ),
        (
            "list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the matching units",
            |kit| list_filters_case(kit).boxed(),
        ),
        (
            "list: a unit written during a traversal is returned at least once, and every other exactly once",
            |kit| list_traversal_case(kit).boxed(),
        ),
        ("list and prune: an invalid limit, cursor or time rejects and changes nothing", |kit| {
            invalid_case(kit).boxed()
        }),
        (
            "isolation: the same id under tenants A, B and none names three units, and every read under one tenant returns only its own",
            |kit| isolation_reads_case(kit).boxed(),
        ),
        (
            "isolation: list, prune and delete under tenant A see and change only its units, and an unscoped list returns only the unscoped units",
            |kit| isolation_lifecycle_case(kit).boxed(),
        ),
        ("isolation: the empty tenant rejects", |kit| empty_tenant_case(kit).boxed()),
    ]
}

fn run_record(
    id: &str,
    mark: &str,
    status: &str,
    lease: Option<Value>,
) -> Result<RunRecord, String> {
    let mut state = run_state(id, 1);
    state["agent"] = json!(mark);
    let mut record =
        json!({ "runId": id, "state": state, "status": status, "version": 0, "journal": [] });
    if let Some(lease) = lease {
        record["lease"] = lease;
    }
    from_json(record)
}

fn far_lease(owner: &str) -> RecordLease {
    RecordLease { owner: owner.to_owned(), expires_at: FAR }
}

fn fence(version: u64) -> Lease {
    Lease { owner: "o".to_owned(), version, expires_at: 0 }
}

fn run_write<'a, S: ManagedRunStoreShape>(
    store: &'a S,
    id: &'a str,
    mark: &'a str,
    scope: &'a ScopeShape,
    variant: usize,
) -> Out<'a, ()> {
    async move {
        let record = run_record(id, mark, "interrupted", None)?;
        let state = record.state.clone();
        let created = store.create(record, scope).await.map_err(text)?;
        ok(&format!("create({id})"), created == Created::Ok)?;
        let acquired = store.acquire(id, 0, far_lease("o"), 0, scope).await.map_err(text)?;
        ok(&format!("acquire({id})"), matches!(acquired, Acquired::Ok(_)))?;
        let status = RUN_STATUSES[variant % 3];
        let mut update = RunWrite::default();
        update.status = Some(status);
        update.state = Some(state);
        let entry = json!({ "key": "k", "outcome": { "type": "returned", "value": mark } });
        update.entry = Some(from_json(entry)?);
        update.expires_at = (status == RunStatus::Running).then_some(FAR);
        if status == RunStatus::Ended {
            update.end = Some(from_json(json!({ "stopReason": "end", "output": mark }))?);
        }
        let written = store.write(id, fence(1), update, scope).await.map_err(text)?;
        ok(&format!("write({id})"), written == Written::Ok)
    }
    .boxed()
}

fn run_read<'a, S: ManagedRunStoreShape>(
    store: &'a S,
    id: &'a str,
    scope: &'a ScopeShape,
) -> Out<'a, String> {
    async move { Ok(format!("{:?}", store.load(id, scope).await.map_err(text)?)) }.boxed()
}

fn acquired_kind(acquired: &Acquired) -> String {
    match acquired {
        Acquired::Ok(_) => "ok",
        Acquired::Conflict(_) => "conflict",
        Acquired::Missing => "missing",
    }
    .to_owned()
}

fn run_claim<'a, S: ManagedRunStoreShape>(
    store: &'a S,
    id: &'a str,
    scope: &'a ScopeShape,
) -> Out<'a, String> {
    async move {
        let lease = RecordLease { owner: "q".to_owned(), expires_at: 1 };
        Ok(acquired_kind(&store.acquire(id, 0, lease, 0, scope).await.map_err(text)?))
    }
    .boxed()
}

fn run_accepted<'a, S: ManagedRunStoreShape>(
    store: &'a S,
    scope: &'a ScopeShape,
) -> BoxFuture<'a, Vec<&'static str>> {
    async move {
        let mut accepted = Vec::new();
        if let Ok(record) = run_record("a", "a", "interrupted", None) {
            if store.create(record, scope).await.is_ok() {
                accepted.push("create");
            }
        }
        if store.load("a", scope).await.is_ok() {
            accepted.push("load");
        }
        if store.acquire("a", 0, far_lease("o"), 0, scope).await.is_ok() {
            accepted.push("acquire");
        }
        if store.write("a", fence(1), RunWrite::default(), scope).await.is_ok() {
            accepted.push("write");
        }
        accepted
    }
    .boxed()
}

async fn leased_delete_case<S: ManagedRunStoreShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let store = (kit.make)(Arc::new(Moving(AtomicU64::new(100))));
    let none = ScopeShape::default();
    let lease = json!({ "owner": "o", "expiresAt": FAR });
    let record = run_record("b", "contract", "running", Some(lease))?;
    ok("create(b)", store.create(record, &none).await.map_err(text)? == Created::Ok)?;
    same("delete(b)", &store.delete("b", &none).await.map_err(text)?, &Deleted::Ok)?;
    let mut update = RunWrite::default();
    update.expires_at = Some(FAR);
    let write = store.write("b", fence(0), update, &none).await.map_err(text)?;
    same("the holder's write", &write, &Written::Lost)?;
    let acquired = store.acquire("b", 0, far_lease("o"), 200, &none).await.map_err(text)?;
    same("acquire", &acquired_kind(&acquired), &"missing".to_owned())
}

async fn prune_status_case<S: ManagedRunStoreShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock) = kit.fresh();
    let none = ScopeShape::default();
    clock.at(100);
    for (id, variant) in [("e1", 0), ("i1", 1), ("r1", 2)] {
        run_write(&store, id, id, &none, variant).await?;
    }
    clock.at(300);
    run_write(&store, "e3", "e3", &none, 0).await?;
    same("prune", &prune(&store, PruneQueryShape::new(200), &none).await?, &names(&["e1"]))?;
    let mut interrupted = PruneQueryShape::new(200);
    interrupted.status = Some(vec![RunStatus::Interrupted]);
    let pruned = prune(&store, interrupted, &none).await?;
    same("prune of interrupted runs", &pruned, &names(&["i1"]))?;
    let mut both = PruneQueryShape::new(FAR);
    both.status = Some(vec![RunStatus::Ended, RunStatus::Interrupted]);
    prune(&store, both, &none).await?;
    same("ids left", &ids(&store, &none).await?, &names(&["r1"]))
}

/// The lifecycle cases of a managed run store. `make_store(clock)` returns a fresh, empty store
/// whose `updated_at` reads `clock`; each case calls it once and moves the clock.
pub fn run_store_lifecycle_contract<S, F>(make_store: F) -> Vec<ContractCase>
where
    S: ManagedRunStoreShape + 'static,
    F: Fn(Arc<dyn Clock>) -> S + Send + Sync + 'static,
{
    let kit = Kit {
        make: Arc::new(make_store),
        write: run_write::<S>,
        read: run_read::<S>,
        claim: Some(run_claim::<S>),
        accepted: run_accepted::<S>,
        statuses: true,
    };
    let mut bodies = shared::<S>();
    bodies.push((
        "delete: a run deleted under a live lease gives ok; its holder's write then gives lost, and acquire gives missing",
        |kit| leased_delete_case(kit).boxed(),
    ));
    bodies.push((
        "prune: deletes only records whose status is in `status` (default ended), never a running one",
        |kit| prune_status_case(kit).boxed(),
    ));
    cases(kit, bodies)
}

fn approval_write<'a, S: ManagedApprovalStoreShape>(
    store: &'a S,
    id: &'a str,
    mark: &'a str,
    scope: &'a ScopeShape,
    _variant: usize,
) -> Out<'a, ()> {
    async move {
        let mut state = run_state(id, 1);
        state["agent"] = json!(mark);
        store.save_run(id, from_json(state)?, scope).await.map_err(text)?;
        let stored = store.load_run(id, scope).await.map_err(text)?;
        let version = stored.map_or(u64::MAX, |run| run.version);
        let claimed = store.claim_run(id, version, scope).await.map_err(text)?;
        ok(&format!("claimRun({id})"), matches!(claimed, RunClaim::Ok(_)))?;
        for suffix in ["p", "a"] {
            let request_id = format!("{id}/{suffix}");
            let fields =
                json!({ "requestId": request_id, "runId": id, "input": mark, "expiresAt": 1 });
            let put = store.put(request(&fields)?, scope).await.map_err(text)?;
            ok(&format!("put({request_id})"), matches!(put, ApprovalWrite::Ok(_)))?;
        }
        let mut update = ApprovalUpdate::new(ApprovalStatus::Approved);
        update.answered_by = Some(mark.to_owned());
        let answered = store.answer(&format!("{id}/a"), 0, update, scope).await.map_err(text)?;
        ok(&format!("answer({id}/a)"), matches!(answered, Some(ApprovalWrite::Ok(_))))
    }
    .boxed()
}

fn approval_read<'a, S: ManagedApprovalStoreShape>(
    store: &'a S,
    id: &'a str,
    scope: &'a ScopeShape,
) -> Out<'a, String> {
    async move {
        let run = store.load_run(id, scope).await.map_err(text)?;
        let p = store.get(&format!("{id}/p"), scope).await.map_err(text)?;
        let a = store.get(&format!("{id}/a"), scope).await.map_err(text)?;
        let mut for_run = store.for_run(id, scope).await.map_err(text)?;
        for_run.sort_by(|x, y| x.request_id.cmp(&y.request_id));
        let mut pending = store.pending_for(None, scope).await.map_err(text)?;
        pending.retain(|record| record.run_id == id);
        Ok(format!("{run:?} {p:?} {a:?} {for_run:?} {pending:?}"))
    }
    .boxed()
}

fn approval_claim<'a, S: ManagedApprovalStoreShape>(
    store: &'a S,
    id: &'a str,
    scope: &'a ScopeShape,
) -> Out<'a, String> {
    async move {
        let kind = match store.claim_run(id, 1, scope).await.map_err(text)? {
            RunClaim::Ok(_) => "ok",
            RunClaim::Conflict(_) => "conflict",
            RunClaim::Missing => "missing",
        };
        Ok(kind.to_owned())
    }
    .boxed()
}

fn approval_accepted<'a, S: ManagedApprovalStoreShape>(
    store: &'a S,
    scope: &'a ScopeShape,
) -> BoxFuture<'a, Vec<&'static str>> {
    async move {
        let mut accepted = Vec::new();
        if let Ok(state) = from_json(run_state("a", 1)) {
            if store.save_run("a", state, scope).await.is_ok() {
                accepted.push("saveRun");
            }
        }
        if store.load_run("a", scope).await.is_ok() {
            accepted.push("loadRun");
        }
        if store.claim_run("a", 1, scope).await.is_ok() {
            accepted.push("claimRun");
        }
        if let Ok(record) = request(&json!({ "requestId": "a/p", "runId": "a" })) {
            if store.put(record, scope).await.is_ok() {
                accepted.push("put");
            }
        }
        if store.get("a/p", scope).await.is_ok() {
            accepted.push("get");
        }
        let update = ApprovalUpdate::new(ApprovalStatus::Approved);
        if store.answer("a/p", 0, update, scope).await.is_ok() {
            accepted.push("answer");
        }
        if store.pending_for(None, scope).await.is_ok() {
            accepted.push("pendingFor");
        }
        if store.for_run("a", scope).await.is_ok() {
            accepted.push("forRun");
        }
        accepted
    }
    .boxed()
}

async fn answerable_case<S: ManagedApprovalStoreShape>(kit: Arc<Kit<S>>) -> Result<(), String> {
    let (store, clock) = kit.fresh();
    let none = ScopeShape::default();
    clock.at(100);
    let units = [
        ("x", "approved", 150, true),
        ("y", "pending", 150, true),
        ("z", "pending", 1_000, true),
        ("w", "approved", 150, false),
    ];
    for (run_id, status, expires_at, stored) in units {
        if stored {
            store.save_run(run_id, from_json(run_state(run_id, 1))?, &none).await.map_err(text)?;
        }
        let request_id = format!("{run_id}/1");
        let fields = json!({ "requestId": request_id, "runId": run_id, "status": status, "expiresAt": expires_at });
        let put = store.put(request(&fields)?, &none).await.map_err(text)?;
        ok(&format!("put({request_id})"), matches!(put, ApprovalWrite::Ok(_)))?;
    }
    let pruned = prune(&store, PruneQueryShape::new(200), &none).await?;
    same("pruned units", &sorted(pruned), &names(&["x", "y"]))?;
    same("units left", &ids(&store, &none).await?, &names(&["w", "z"]))
}

/// The lifecycle cases of a managed approval store, whose unit is a run id: its stored run and
/// every approval record of the run. `make_store(clock)` as for [`run_store_lifecycle_contract`].
pub fn approval_store_lifecycle_contract<S, F>(make_store: F) -> Vec<ContractCase>
where
    S: ManagedApprovalStoreShape + 'static,
    F: Fn(Arc<dyn Clock>) -> S + Send + Sync + 'static,
{
    let kit = Kit {
        make: Arc::new(make_store),
        write: approval_write::<S>,
        read: approval_read::<S>,
        claim: Some(approval_claim::<S>),
        accepted: approval_accepted::<S>,
        statuses: false,
    };
    let mut bodies = shared::<S>();
    bodies.push((
        "prune: a unit goes only when it holds a stored run and no pending request still answerable at `before`",
        |kit| answerable_case(kit).boxed(),
    ));
    cases(kit, bodies)
}

fn exchange(run_id: &str, text: &str) -> ConversationExchange {
    ConversationExchange { run_id: run_id.to_owned(), input: text.to_owned(), output: json!(text) }
}

fn conversation_write<'a, S: ManagedConversationStoreShape>(
    store: &'a S,
    id: &'a str,
    mark: &'a str,
    scope: &'a ScopeShape,
    _variant: usize,
) -> Out<'a, ()> {
    async move { store.append(id, exchange(&format!("{id}/1"), mark), scope).await.map_err(text) }
        .boxed()
}

fn conversation_read<'a, S: ManagedConversationStoreShape>(
    store: &'a S,
    id: &'a str,
    scope: &'a ScopeShape,
) -> Out<'a, String> {
    async move { Ok(format!("{:?}", store.load(id, 10, scope).await.map_err(text)?)) }.boxed()
}

fn conversation_accepted<'a, S: ManagedConversationStoreShape>(
    store: &'a S,
    scope: &'a ScopeShape,
) -> BoxFuture<'a, Vec<&'static str>> {
    async move {
        let mut accepted = Vec::new();
        if store.append("a", exchange("a/1", "a"), scope).await.is_ok() {
            accepted.push("append");
        }
        if store.load("a", 10, scope).await.is_ok() {
            accepted.push("load");
        }
        accepted
    }
    .boxed()
}

async fn append_after_delete_case<S: ManagedConversationStoreShape>(
    kit: Arc<Kit<S>>,
) -> Result<(), String> {
    let store = (kit.make)(Arc::new(Moving(AtomicU64::new(100))));
    let none = ScopeShape::default();
    conversation_write(&store, "c", "one", &none, 0).await?;
    store.append("c", exchange("c/2", "two"), &none).await.map_err(text)?;
    store.delete("c", &none).await.map_err(text)?;
    store.append("c", exchange("c/3", "three"), &none).await.map_err(text)?;
    let loaded = store.load("c", 10, &none).await.map_err(text)?;
    same("load after delete and append", &loaded, &vec![exchange("c/3", "three")])
}

/// The lifecycle cases of a managed conversation store, whose unit is a conversation.
/// `make_store(clock)` as for [`run_store_lifecycle_contract`].
pub fn conversation_store_lifecycle_contract<S, F>(make_store: F) -> Vec<ContractCase>
where
    S: ManagedConversationStoreShape + 'static,
    F: Fn(Arc<dyn Clock>) -> S + Send + Sync + 'static,
{
    let kit = Kit {
        make: Arc::new(make_store),
        write: conversation_write::<S>,
        read: conversation_read::<S>,
        claim: None,
        accepted: conversation_accepted::<S>,
        statuses: false,
    };
    let mut bodies = shared::<S>();
    bodies.push((
        "delete: an append to a deleted conversation starts a conversation of one exchange",
        |kit| append_after_delete_case(kit).boxed(),
    ));
    cases(kit, bodies)
}

type RunMaker = Arc<dyn Fn() -> Box<dyn ManagedRunStoreShape<Value>> + Send + Sync>;
type AskMaker = Arc<dyn Fn() -> Box<dyn ManagedApprovalStoreShape<Value, Value>> + Send + Sync>;

/// The stores [`opaque_field_contract`] checks, each optional: start from `default()` and add
/// them with [`OpaqueStores::runs`] and [`OpaqueStores::approvals`].
#[derive(Default)]
pub struct OpaqueStores(Option<RunMaker>, Option<AskMaker>);

impl OpaqueStores {
    /// Checks the run stores `make` returns, fresh and empty, whose state slot holds JSON.
    pub fn runs<S: ManagedRunStoreShape<Value> + 'static>(
        self,
        make: impl Fn() -> S + Send + Sync + 'static,
    ) -> Self {
        Self(Some(Arc::new(move || Box::new(make()))), self.1)
    }

    /// Checks the approval stores `make` returns, fresh and empty, whose state and ask slots hold
    /// JSON.
    pub fn approvals<S: ManagedApprovalStoreShape<Value, Value> + 'static>(
        self,
        make: impl Fn() -> S + Send + Sync + 'static,
    ) -> Self {
        Self(self.0, Some(Arc::new(move || Box::new(make()))))
    }
}

const OPAQUE_RUNS: &str =
    "opaque fields: a run store keeps any JSON in its state slot, through create, write and load";
const OPAQUE_ASKS: &str = "opaque fields: an approval store keeps any JSON in its state and ask slots, through saveRun, loadRun, claimRun, put, get and answer";

/// The opaque-field cases: a store whose state and ask slots are `serde_json::Value` keeps any
/// JSON there, an object or a string, equal after a JSON round trip. An adapter that maps a state
/// to typed columns fails them, and cannot be the inner store of an encrypting wrapper.
pub fn opaque_field_contract(stores: OpaqueStores) -> Vec<ContractCase> {
    let runs = stores.0.map(|make| ContractCase::new(OPAQUE_RUNS, move || opaque_runs(make())));
    let asks = stores.1.map(|make| ContractCase::new(OPAQUE_ASKS, move || opaque_asks(make())));
    runs.into_iter().chain(asks).collect()
}

/// An envelope object and envelope text.
fn opaque_values() -> [Value; 2] {
    [json!({ "v": 1, "kid": "k", "iv": "aaaa", "ct": "bbbb" }), json!("sealed")]
}

async fn opaque_runs(store: Box<dyn ManagedRunStoreShape<Value>>) -> Result<(), String> {
    let (none, values) = (ScopeShape::default(), opaque_values());
    for (index, value) in values.iter().enumerate() {
        let id = format!("run-{index}");
        let record = json!({ "runId": id, "state": value, "status": "running", "version": 0,
            "lease": { "owner": "o", "expiresAt": FAR }, "journal": [] });
        let created = store.create(from_json(record)?, &none).await.map_err(text)?;
        same("create", &created, &Created::Ok)?;
        let loaded = store.load(&id, &none).await.map_err(text)?.map(|record| record.state);
        same("state after create", &loaded, &Some(value.clone()))?;
        let mut update = RunWriteOf::default();
        (update.state, update.expires_at) = (Some(values[1 - index].clone()), Some(FAR));
        let written = store.write(&id, fence(0), update, &none).await.map_err(text)?;
        same("write", &written, &Written::Ok)?;
        let loaded = store.load(&id, &none).await.map_err(text)?.map(|record| record.state);
        same("state after write", &loaded, &Some(values[1 - index].clone()))?;
    }
    Ok(())
}

type Asks = Box<dyn ManagedApprovalStoreShape<Value, Value>>;

async fn opaque_asks(store: Asks) -> Result<(), String> {
    let (none, ask) = (ScopeShape::default(), Some(json!(["a", 1, { "b": null }])));
    for (index, value) in opaque_values().into_iter().enumerate() {
        let (run_id, request_id) = (format!("run-{index}"), format!("req-{index}"));
        store.save_run(&run_id, value.clone(), &none).await.map_err(text)?;
        let stored = store.load_run(&run_id, &none).await.map_err(text)?;
        same("state after saveRun", &stored.as_ref().map(|run| &run.state), &Some(&value))?;
        let version = stored.map_or(u64::MAX, |run| run.version);
        let claim = store.claim_run(&run_id, version, &none).await.map_err(text)?;
        let claimed = if let RunClaimOf::Ok(run) = claim { Some(run.state) } else { None };
        same("state after claimRun", &claimed, &Some(value))?;
        let record = request(&json!({ "requestId": request_id, "runId": run_id }))?;
        let put = store.put(ApprovalRecordOf { record, elicitation: ask.clone() }, &none).await;
        ok("put", matches!(put.map_err(text)?, ApprovalWriteOf::Ok(_)))?;
        let got = store.get(&request_id, &none).await.map_err(text)?;
        same("elicitation after get", &got.and_then(|record| record.elicitation), &ask)?;
        let update = ApprovalUpdate::new(ApprovalStatus::Approved);
        let answer = store.answer(&request_id, 0, update, &none).await.map_err(text)?;
        let asked = if let Some(ApprovalWriteOf::Ok(of)) = answer { of.elicitation } else { None };
        same("elicitation after answer", &asked, &ask)?;
    }
    Ok(())
}
