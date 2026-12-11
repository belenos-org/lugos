// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Runner-agnostic contract suites of the conversation store (ADR 0007, section 3; ADR 0008,
//! section 6) and the run store (ADR 0008, section 1). Records and exchanges are written in the
//! reference's JSON form, so that a case reads as the reference's does.

use crate::contracts::{ContractCase, same};
use futures::future::join_all;
use lugos_core::{
    Acquired, BoxError, ConversationExchange, ConversationStore, Created, JournalEntry, Lease,
    RecordLease, RunRecord, RunStatus, RunStore, RunWrite, SerializedRunState, Written,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::future::Future;
use std::sync::Arc;

/// A case named `name` that runs `body` on a fresh store from `make`.
pub(crate) fn case<S, F, B, Fut>(name: &str, make: &Arc<F>, body: B) -> ContractCase
where
    F: Fn() -> S + Send + Sync + 'static,
    B: Fn(S) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<(), String>> + Send + 'static,
{
    let make = Arc::clone(make);
    ContractCase::new(name, move || body(make()))
}

pub(crate) fn text(error: impl ToString) -> String {
    error.to_string()
}

pub(crate) fn from_json<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(text)
}

pub(crate) fn sorted(mut values: Vec<String>) -> Vec<String> {
    values.sort();
    values
}

pub(crate) fn names(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

fn exchange(run_id: &str, output: Value) -> ConversationExchange {
    ConversationExchange {
        run_id: run_id.to_owned(),
        input: format!("question of {run_id}").into(),
        output,
    }
}

fn answer(run_id: &str) -> ConversationExchange {
    exchange(run_id, json!(format!("answer to {run_id}")))
}

/// Appends `exchanges` to `id`, one after the other.
async fn append_all<S: ConversationStore>(
    store: &S,
    id: &str,
    exchanges: &[ConversationExchange],
) -> Result<(), String> {
    for item in exchanges {
        store.append(id, item.clone()).await.map_err(text)?;
    }
    Ok(())
}

async fn loaded<S: ConversationStore>(
    store: &S,
    id: &str,
    last: usize,
) -> Result<Vec<ConversationExchange>, String> {
    store.load(id, last).await.map_err(text)
}

async fn whole<S: ConversationStore>(store: S) -> Result<(), String> {
    let exchanges = [
        answer("run-1"),
        exchange(
            "run-2",
            json!({ "answer": "Paris", "sources": ["doc#0"], "score": 0.5, "final": true }),
        ),
        exchange("run-3", Value::Null),
        // An input of parts, media included, is kept whole too (ADR 0025 §5).
        ConversationExchange {
            input: from_json(json!([
                { "type": "image", "mediaType": "image/png", "data": "iVBORw0KGgo=" },
                { "type": "file", "mediaType": "application/pdf", "url": "https://example.test/a.pdf" },
                { "type": "text", "text": "question of run-4" },
            ]))?,
            ..answer("run-4")
        },
    ];
    append_all(&store, "conv-1", &exchanges).await?;
    same("load", &loaded(&store, "conv-1", 10).await?, &exchanges.to_vec())
}

async fn last<S: ConversationStore>(store: S) -> Result<(), String> {
    let exchanges: Vec<_> = ["run-1", "run-2", "run-3", "run-4"].map(answer).into();
    append_all(&store, "conv-1", &exchanges).await?;
    same("load of the last 2", &loaded(&store, "conv-1", 2).await?, &exchanges[2..].to_vec())?;
    same("load of the last 4", &loaded(&store, "conv-1", 4).await?, &exchanges)
}

async fn isolated<S: ConversationStore>(store: S) -> Result<(), String> {
    append_all(&store, "conv-a", &[answer("a-1")]).await?;
    append_all(&store, "conv-b", &[answer("b-1")]).await?;
    append_all(&store, "conv-a", &[answer("a-2")]).await?;
    same(
        "load of conv-a",
        &loaded(&store, "conv-a", 10).await?,
        &vec![answer("a-1"), answer("a-2")],
    )?;
    same("load of conv-b", &loaded(&store, "conv-b", 10).await?, &vec![answer("b-1")])
}

async fn unknown<S: ConversationStore>(store: S) -> Result<(), String> {
    same("load from an empty store", &loaded(&store, "unknown", 10).await?, &vec![])?;
    append_all(&store, "conv-1", &[answer("run-1")]).await?;
    same("load of an unknown id", &loaded(&store, "unknown", 10).await?, &vec![])
}

async fn retried<S: ConversationStore>(store: S) -> Result<(), String> {
    let first = [answer("run-1"), answer("run-2")];
    let retry = exchange("run-1", json!("answer of a retry"));
    append_all(&store, "conv-1", &[first[0].clone(), first[1].clone(), retry]).await?;
    same("load", &loaded(&store, "conv-1", 10).await?, &first.to_vec())
}

/// The conversation store contract cases. `make_store()` returns a fresh, empty store; each case
/// calls it once. `last` is always positive, as the core passes it.
pub fn conversation_store_contract<S, F>(make_store: F) -> Vec<ContractCase>
where
    S: ConversationStore + 'static,
    F: Fn() -> S + Send + Sync + 'static,
{
    let make = Arc::new(make_store);
    vec![
        case("load: returns the exchanges whole, in append order", &make, whole),
        case("load: returns the last `last` exchanges, in append order", &make, last),
        case(
            "load: ids are isolated: each id returns only the exchanges appended to it",
            &make,
            isolated,
        ),
        case(
            "load: an unknown id returns [], in an empty store and beside other conversations",
            &make,
            unknown,
        ),
        case(
            "append: an exchange with the same runId as a stored one stores nothing, and the first is kept",
            &make,
            retried,
        ),
    ]
}

/// The JSON form of a run state at `step`.
pub(crate) fn run_state(run_id: &str, step: u64) -> Value {
    json!({
        "version": 1, "runId": run_id, "agent": "contract",
        "messages": [{ "role": "user", "content": [{ "type": "text", "text": format!("step {step}") }] }],
        "step": step, "usage": { "inputTokens": step, "outputTokens": 0 },
        "pendingToolCalls": [], "toolResults": [], "approvals": [],
    })
}

/// The record of `run-1` at step 1, leased by `a` until 100, with `fields` set (`null` removes one).
fn record(fields: Value) -> Result<RunRecord, String> {
    let mut base = json!({
        "runId": "run-1", "state": run_state("run-1", 1), "status": "running", "version": 0,
        "lease": { "owner": "a", "expiresAt": 100 }, "journal": [],
    });
    for (key, value) in fields.as_object().into_iter().flatten() {
        if value.is_null() {
            base.as_object_mut().map(|object| object.remove(key));
        } else {
            base[key] = value.clone();
        }
    }
    from_json(base)
}

fn returned(key: &str, attempt: Option<&str>) -> Value {
    let mut entry = json!({ "key": key, "outcome": { "type": "returned", "value": { "id": key, "sent": [1, 2] } } });
    if let Some(attempt) = attempt {
        entry["attempt"] = json!(attempt);
    }
    entry
}

fn lease(owner: &str, version: u64) -> Lease {
    Lease { owner: owner.to_owned(), version, expires_at: 0 }
}

fn held(owner: &str, expires_at: u64) -> RecordLease {
    RecordLease { owner: owner.to_owned(), expires_at }
}

fn update(expires_at: Option<u64>) -> RunWrite {
    let mut update = RunWrite::default();
    update.expires_at = expires_at;
    update
}

/// Loads `run_id`, failing unless the record is unchanged by a JSON round trip.
async fn load<S: RunStore>(store: &S, run_id: &str) -> Result<Option<RunRecord>, String> {
    let record = store.load(run_id).await.map_err(text)?;
    if let Some(found) = &record {
        let again = from_json::<RunRecord>(serde_json::to_value(found).map_err(text)?);
        if again.as_ref() != Ok(found) {
            return Err(format!("load({run_id}) changes in a JSON round trip"));
        }
    }
    Ok(record)
}

/// The journal of `run-1`, sorted by key: its order is free.
async fn journal<S: RunStore>(store: &S) -> Result<Vec<JournalEntry>, String> {
    let mut entries = load(store, "run-1").await?.map(|record| record.journal).unwrap_or_default();
    entries.sort_by(|a, b| a.key.cmp(&b.key));
    Ok(entries)
}

fn failed(error: BoxError) -> String {
    error.to_string()
}

async fn create<S: RunStore>(store: S) -> Result<(), String> {
    same("load of an unknown run", &load(&store, "run-1").await?, &None)?;
    let stored = record(json!({ "journal": [returned("k1", Some("req-1")), { "key": "k2" }] }))?;
    same("create", &store.create(stored.clone()).await.map_err(failed)?, &Created::Ok)?;
    same("load", &load(&store, "run-1").await?, &Some(stored.clone()))?;
    let other = record(json!({ "state": run_state("run-1", 2), "version": 5 }))?;
    same(
        "create of an existing runId",
        &store.create(other).await.map_err(failed)?,
        &Created::Conflict,
    )?;
    same("load after a conflict", &load(&store, "run-1").await?, &Some(stored))
}

async fn acquire<S: RunStore>(store: S) -> Result<(), String> {
    let free = record(json!({ "status": "interrupted", "version": 3, "lease": null }))?;
    store.create(free.clone()).await.map_err(failed)?;
    let b =
        RunRecord { version: 4, status: RunStatus::Running, lease: Some(held("b", 200)), ..free };
    let acquired = store.acquire("run-1", 3, held("b", 200), 50).await.map_err(failed)?;
    same("acquire", &acquired, &Acquired::Ok(b.clone()))?;
    same("load after acquire", &load(&store, "run-1").await?, &Some(b.clone()))?;
    let c = RunRecord { version: 5, lease: Some(held("c", 300)), ..b };
    let expired = store.acquire("run-1", 4, held("c", 300), 200).await.map_err(failed)?;
    same("acquire at expiresAt", &expired, &Acquired::Ok(c))?;
    let missing = store.acquire("run-2", 0, held("c", 300), 0).await.map_err(failed)?;
    same("acquire of an unknown run", &missing, &Acquired::Missing)
}

async fn compare_and_set<S: RunStore>(store: S) -> Result<(), String> {
    let stored = record(json!({ "version": 2 }))?;
    store.create(stored.clone()).await.map_err(failed)?;
    let conflict = Acquired::Conflict(stored.clone());
    let live = store.acquire("run-1", 2, held("b", 300), 99).await.map_err(failed)?;
    same("acquire of a live lease", &live, &conflict)?;
    let stale = store.acquire("run-1", 1, held("b", 300), 100).await.map_err(failed)?;
    same("acquire with a stale version", &stale, &conflict)?;
    same("load after the conflicts", &load(&store, "run-1").await?, &Some(stored))
}

async fn under_lease<S: RunStore>(store: S) -> Result<(), String> {
    store.create(record(json!({}))?).await.map_err(failed)?;
    let mut write = update(Some(150));
    write.state = Some(from_json::<SerializedRunState>(run_state("run-1", 2))?);
    write.status = Some(RunStatus::Interrupted);
    same(
        "write",
        &store.write("run-1", lease("a", 0), write).await.map_err(failed)?,
        &Written::Ok,
    )?;
    let renewed = record(json!({ "state": run_state("run-1", 2), "status": "interrupted" }))?;
    let leased = RunRecord { lease: Some(held("a", 150)), ..renewed.clone() };
    same("load", &load(&store, "run-1").await?, &Some(leased))?;
    same(
        "release",
        &store.write("run-1", lease("a", 0), update(None)).await.map_err(failed)?,
        &Written::Ok,
    )?;
    let released = RunRecord { lease: None, ..renewed };
    same("load after release", &load(&store, "run-1").await?, &Some(released))?;
    let late = store.write("run-1", lease("a", 0), update(Some(200))).await.map_err(failed)?;
    same("write after release", &late, &Written::Lost)
}

fn ending() -> Result<RunWrite, String> {
    let mut write = update(None);
    write.status = Some(RunStatus::Ended);
    write.end = Some(from_json(json!({ "stopReason": "end" }))?);
    Ok(write)
}

async fn fencing<S: RunStore>(store: S) -> Result<(), String> {
    store.create(record(json!({}))?).await.map_err(failed)?;
    let taken = match store.acquire("run-1", 0, held("b", 300), 100).await.map_err(failed)? {
        Acquired::Ok(record) => record,
        other => return Err(format!("acquire of an expired lease gave {other:?}")),
    };
    let write = ending()?;
    let olds = [lease("a", 0), lease("a", 1), lease("b", 0)];
    let writes = join_all(olds.map(|old| store.write("run-1", old, write.clone()))).await;
    let writes = writes.into_iter().collect::<Result<Vec<_>, _>>().map_err(failed)?;
    same("writes with an old owner or version", &writes, &vec![Written::Lost; 3])?;
    same("load after the fenced writes", &load(&store, "run-1").await?, &Some(taken))?;
    let unknown = store.write("run-2", lease("a", 0), write).await.map_err(failed)?;
    same("write of an unknown run", &unknown, &Written::Lost)
}

async fn ended<S: RunStore>(store: S) -> Result<(), String> {
    store.create(record(json!({}))?).await.map_err(failed)?;
    let end = json!({ "stopReason": "end", "output": { "answer": "Paris", "sources": ["doc#0"] } });
    let mut write = update(Some(100));
    write.status = Some(RunStatus::Ended);
    write.end = Some(from_json(end.clone())?);
    store.write("run-1", lease("a", 0), write).await.map_err(failed)?;
    let stored = record(json!({ "status": "ended", "end": end }))?;
    same("load", &load(&store, "run-1").await?, &Some(stored.clone()))?;
    let mut again = update(Some(200));
    again.status = Some(RunStatus::Running);
    let write = store.write("run-1", lease("a", 0), again).await.map_err(failed)?;
    same("write of an ended run", &write, &Written::Lost)?;
    let acquire = store.acquire("run-1", 0, held("b", 300), 1_000).await.map_err(failed)?;
    same("acquire of an ended run", &acquire, &Acquired::Conflict(stored.clone()))?;
    same("load after the refusals", &load(&store, "run-1").await?, &Some(stored))
}

async fn replaced<S: RunStore>(store: S) -> Result<(), String> {
    store.create(record(json!({}))?).await.map_err(failed)?;
    let entries: Vec<JournalEntry> = from_json(json!([
        { "key": "k1", "attempt": "req-1" },
        returned("k1", Some("req-1")),
        { "key": "k2", "outcome": { "type": "coded", "code": "tool_failed", "message": "quota" } },
        { "key": "k3", "outcome": { "type": "threw", "error": { "name": "Error", "message": "down" } } },
    ]))?;
    for entry in &entries {
        let mut write = update(Some(100));
        write.entry = Some(entry.clone());
        store.write("run-1", lease("a", 0), write).await.map_err(failed)?;
    }
    same("journal", &journal(&store).await?, &entries[1..].to_vec())?;
    let state = load(&store, "run-1").await?.map(|record| record.state);
    same("state", &state, &Some(from_json(run_state("run-1", 1))?))
}

async fn concurrent<S: RunStore>(store: S) -> Result<(), String> {
    store.create(record(json!({}))?).await.map_err(failed)?;
    let entries: Vec<JournalEntry> =
        from_json(json!([returned("k1", None), returned("k2", None)]))?;
    let writes = entries.iter().map(|entry| {
        let mut write = update(Some(100));
        write.entry = Some(entry.clone());
        store.write("run-1", lease("a", 0), write)
    });
    let writes =
        join_all(writes).await.into_iter().collect::<Result<Vec<_>, _>>().map_err(failed)?;
    same("writes", &writes, &vec![Written::Ok, Written::Ok])?;
    same("journal", &journal(&store).await?, &entries)
}

/// The run store contract cases. `make_store()` returns a fresh, empty store; each case calls it
/// once. Every loaded record must equal itself after a JSON round trip; journal order is free.
pub fn run_store_contract<S, F>(make_store: F) -> Vec<ContractCase>
where
    S: RunStore + 'static,
    F: Fn() -> S + Send + Sync + 'static,
{
    let make = Arc::new(make_store);
    vec![
        case(
            "create: stores a new record, which load returns whole, unchanged by a JSON round trip; an existing runId gives conflict and is not overwritten",
            &make,
            create,
        ),
        case(
            "acquire: with the current version and a free or expired lease, increments the version, sets the lease and the status running; an unknown run gives missing",
            &make,
            acquire,
        ),
        case(
            "acquire: compare-and-set: a live lease or a stale version gives conflict with the stored record and changes nothing",
            &make,
            compare_and_set,
        ),
        case(
            "write: under the lease, applies the update and renews or releases the lease without changing the version",
            &make,
            under_lease,
        ),
        case(
            "write: fencing: after a takeover, a write with the old owner or version gives lost and changes nothing",
            &make,
            fencing,
        ),
        case(
            "ended: an ended record never changes: write gives lost, even under its lease, and acquire gives conflict",
            &make,
            ended,
        ),
        case(
            "write: a journal entry replaces the one with the same key, or is added, whole with its attempt and outcome",
            &make,
            replaced,
        ),
        case(
            "write: concurrent writes of distinct journal entries under one lease both persist",
            &make,
            concurrent,
        ),
    ]
}
