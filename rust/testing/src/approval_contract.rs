// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The runner-agnostic contract suite of the approval store (ADR 0004, sections 1, 3 and 4).
//! Records and answers are written in the reference's JSON form, so that a case reads as the
//! reference's does.

use crate::contracts::{ContractCase, same};
use crate::store_contracts::{case, from_json, run_state, text};
use lugos_core::{
    ApprovalRecord, ApprovalStore, ApprovalUpdate, ApprovalWrite, RunClaim, SerializedRunState,
    StoredRun,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::sync::Arc;

/// The request `req-1` of `run-1`, with `fields` set over it.
pub(crate) fn request(fields: &Value) -> Result<ApprovalRecord, String> {
    let mut record = json!({
        "requestId": "req-1", "runId": "run-1", "callId": "call-1", "toolName": "send_email",
        "input": { "to": "a@example.invalid" }, "effect": "external", "assignees": ["ana"],
        "createdAt": 1_000, "expiresAt": 61_000, "status": "pending", "version": 0,
    });
    merge(&mut record, fields);
    from_json(record)
}

/// Sets each field of `fields` on `target`.
fn merge(target: &mut Value, fields: &Value) {
    for (key, value) in fields.as_object().into_iter().flatten() {
        target[key] = value.clone();
    }
}

/// `record` with the fields of `update` set over it, at `version`.
fn answered(
    record: &ApprovalRecord,
    update: &Value,
    version: u64,
) -> Result<ApprovalRecord, String> {
    let mut merged = serde_json::to_value(record).map_err(text)?;
    merge(&mut merged, update);
    merged["version"] = json!(version);
    from_json(merged)
}

fn field<T: DeserializeOwned>(fields: &Value, key: &str) -> Result<Option<T>, String> {
    fields.get(key).cloned().map(from_json).transpose()
}

/// The update an answer gives, read from its JSON form.
fn update(fields: &Value) -> Result<ApprovalUpdate, String> {
    let mut update = ApprovalUpdate::new(from_json(fields["status"].clone())?);
    update.answered_by = field(fields, "answeredBy")?;
    update.answered_at = field(fields, "answeredAt")?;
    update.reason = field(fields, "reason")?;
    update.edited_input = fields.get("editedInput").cloned();
    update.content = fields.get("content").cloned();
    update.action = field(fields, "action")?;
    Ok(update)
}

fn state(run_id: &str, step: u64) -> Result<SerializedRunState, String> {
    from_json(run_state(run_id, step))
}

fn requests(fields: &[Value]) -> Result<Vec<ApprovalRecord>, String> {
    fields.iter().map(request).collect()
}

fn ids(records: Vec<ApprovalRecord>) -> Vec<String> {
    records.into_iter().map(|record| record.request_id).collect()
}

fn names(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

/// Puts `records`, failing unless each put is accepted.
async fn put_all<S: ApprovalStore>(store: &S, records: &[ApprovalRecord]) -> Result<(), String> {
    for record in records {
        let written = store.put(record.clone()).await.map_err(text)?;
        if !matches!(written, ApprovalWrite::Ok(_)) {
            return Err(format!("put {}: expected ok, got {written:?}", record.request_id));
        }
    }
    Ok(())
}

async fn answer<S: ApprovalStore>(
    store: &S,
    request_id: &str,
    version: u64,
    fields: &Value,
) -> Result<Option<ApprovalWrite>, String> {
    store.answer(request_id, version, update(fields)?).await.map_err(text)
}

async fn get<S: ApprovalStore>(
    store: &S,
    request_id: &str,
) -> Result<Option<ApprovalRecord>, String> {
    store.get(request_id).await.map_err(text)
}

async fn pending<S: ApprovalStore>(
    store: &S,
    assignee: Option<&str>,
) -> Result<Vec<ApprovalRecord>, String> {
    store.pending_for(assignee).await.map_err(text)
}

/// The records of `run_id`, by request id: their order is free.
async fn for_run<S: ApprovalStore>(store: &S, run_id: &str) -> Result<Vec<ApprovalRecord>, String> {
    let mut records = store.for_run(run_id).await.map_err(text)?;
    records.sort_by(|a, b| a.request_id.cmp(&b.request_id));
    Ok(records)
}

async fn version<S: ApprovalStore>(store: &S, run_id: &str) -> Result<u64, String> {
    match store.load_run(run_id).await.map_err(text)? {
        Some(run) => Ok(run.version),
        None => Err(format!("load_run({run_id}) is None after save_run")),
    }
}

async fn put_conflict<S: ApprovalStore>(store: S) -> Result<(), String> {
    let record = request(&json!({}))?;
    let first = store.put(record.clone()).await.map_err(text)?;
    same("first put", &first, &ApprovalWrite::Ok(record.clone()))?;
    let second = store.put(request(&json!({ "toolName": "other" }))?).await.map_err(text)?;
    same("second put", &second, &ApprovalWrite::Conflict(record.clone()))?;
    same("get", &get(&store, "req-1").await?, &Some(record))?;
    same("get of an unknown requestId", &get(&store, "unknown").await?, &None)
}

async fn effect_and_reason<S: ApprovalStore>(store: S) -> Result<(), String> {
    let record = request(&json!({ "requestReason": "send_email needs approval" }))?;
    put_all(&store, &[record.clone()]).await?;
    same("get", &get(&store, "req-1").await?, &Some(record.clone()))?;
    same("pending_for", &pending(&store, None).await?, &vec![record.clone()])?;
    let fields = json!({
        "status": "denied", "answeredBy": "ana", "answeredAt": 2_000, "reason": "Not today.",
    });
    let done = answered(&record, &fields, 1)?;
    let written = answer(&store, "req-1", 0, &fields).await?;
    same("answer", &written, &Some(ApprovalWrite::Ok(done.clone())))?;
    same("for_run", &for_run(&store, "run-1").await?, &vec![done])
}

async fn elicitation<S: ApprovalStore>(store: S) -> Result<(), String> {
    let elicitation = json!({
        "message": "Which Ana do you mean?",
        "requestedSchema": {
            "type": "object",
            "properties": { "person": { "type": "string", "enum": ["Ana Lima", "Ana Ruiz"] } },
            "required": ["person"],
        },
    });
    let record =
        request(&json!({ "toolName": "ask", "effect": "read", "elicitation": elicitation }))?;
    let declined =
        request(&json!({ "requestId": "req-2", "toolName": "ask", "elicitation": elicitation }))?;
    put_all(&store, &[record.clone(), declined.clone()]).await?;
    same("get", &get(&store, "req-1").await?, &Some(record.clone()))?;
    same("pending_for", &pending(&store, None).await?, &vec![record.clone(), declined.clone()])?;
    let fields = json!({
        "status": "approved", "answeredBy": "ana", "answeredAt": 2_000,
        "content": { "person": "Ana Lima" }, "action": "accept",
    });
    let done = answered(&record, &fields, 1)?;
    let written = answer(&store, "req-1", 0, &fields).await?;
    same("answer", &written, &Some(ApprovalWrite::Ok(done.clone())))?;
    let decline = json!({ "status": "denied", "reason": "declined", "action": "decline" });
    answer(&store, "req-2", 0, &decline).await?;
    same("get after answer", &get(&store, "req-1").await?, &Some(done.clone()))?;
    let both = vec![done, answered(&declined, &decline, 1)?];
    same("for_run", &for_run(&store, "run-1").await?, &both)
}

async fn outcome_unknown<S: ApprovalStore>(store: S) -> Result<(), String> {
    let record = request(&json!({ "effect": "write", "outcomeUnknown": { "key": "run-1:1:0" } }))?;
    put_all(&store, &[record.clone()]).await?;
    same("get", &get(&store, "req-1").await?, &Some(record.clone()))?;
    same("pending_for", &pending(&store, None).await?, &vec![record.clone()])?;
    let fields = json!({ "status": "approved", "answeredBy": "ana" });
    let done = answered(&record, &fields, 1)?;
    let written = answer(&store, "req-1", 0, &fields).await?;
    same("answer", &written, &Some(ApprovalWrite::Ok(done.clone())))?;
    same("for_run", &for_run(&store, "run-1").await?, &vec![done])
}

async fn current_version<S: ApprovalStore>(store: S) -> Result<(), String> {
    put_all(&store, &[request(&json!({ "version": 3 }))?]).await?;
    let fields = json!({
        "status": "edited", "answeredBy": "ana", "answeredAt": 2_000,
        "editedInput": { "to": "b@example.invalid" },
    });
    let record = answered(&request(&json!({}))?, &fields, 4)?;
    let written = answer(&store, "req-1", 3, &fields).await?;
    same("answer", &written, &Some(ApprovalWrite::Ok(record.clone())))?;
    same("get after answer", &get(&store, "req-1").await?, &Some(record))
}

async fn stale_answer<S: ApprovalStore>(store: S) -> Result<(), String> {
    put_all(&store, &[request(&json!({}))?]).await?;
    let first = json!({ "status": "approved", "answeredBy": "ana", "answeredAt": 2 });
    answer(&store, "req-1", 0, &first).await?;
    let Some(record) = get(&store, "req-1").await? else {
        return Err("get after answer: expected the record, got None".to_owned());
    };
    let stale = json!({ "status": "denied", "answeredBy": "bob", "reason": "no" });
    let written = answer(&store, "req-1", 0, &stale).await?;
    same("stale answer", &written, &Some(ApprovalWrite::Conflict(record.clone())))?;
    same("get after a stale answer", &get(&store, "req-1").await?, &Some(record))
}

async fn unknown_answer<S: ApprovalStore>(store: S) -> Result<(), String> {
    let written = answer(&store, "unknown", 0, &json!({ "status": "approved" })).await?;
    same("answer to an unknown requestId (None is missing)", &written, &None)
}

async fn save_run<S: ApprovalStore>(store: S) -> Result<(), String> {
    let unknown = store.load_run("run-1").await.map_err(text)?;
    same("load_run of an unknown run", &unknown, &None)?;
    store.save_run("run-1", state("run-1", 1)?).await.map_err(text)?;
    let first = version(&store, "run-1").await?;
    store.save_run("run-1", state("run-1", 2)?).await.map_err(text)?;
    let second = version(&store, "run-1").await?;
    if second == first {
        return Err(format!("save_run kept version {first}"));
    }
    let run = StoredRun { state: state("run-1", 2)?, version: second, claimed: false };
    same("load_run", &store.load_run("run-1").await.map_err(text)?, &Some(run))
}

async fn second_claim<S: ApprovalStore>(store: S) -> Result<(), String> {
    let unknown = store.claim_run("run-1", 0).await.map_err(text)?;
    same("claim of an unknown run", &unknown, &RunClaim::Missing)?;
    store.save_run("run-1", state("run-1", 1)?).await.map_err(text)?;
    let current = version(&store, "run-1").await?;
    let run = StoredRun { state: state("run-1", 1)?, version: current, claimed: true };
    let first = store.claim_run("run-1", current).await.map_err(text)?;
    same("first claim", &first, &RunClaim::Ok(run.clone()))?;
    let loaded = store.load_run("run-1").await.map_err(text)?;
    same("load_run after the claim", &loaded, &Some(run.clone()))?;
    let second = store.claim_run("run-1", current).await.map_err(text)?;
    same("second claim", &second, &RunClaim::Conflict(run))?;
    store.save_run("run-1", state("run-1", 2)?).await.map_err(text)?;
    let next = version(&store, "run-1").await?;
    match store.claim_run("run-1", next).await.map_err(text)? {
        RunClaim::Ok(_) => Ok(()),
        other => Err(format!("claim after a new save_run: expected ok, got {other:?}")),
    }
}

async fn stale_claim<S: ApprovalStore>(store: S) -> Result<(), String> {
    store.save_run("run-1", state("run-1", 1)?).await.map_err(text)?;
    let stale = version(&store, "run-1").await?;
    store.save_run("run-1", state("run-1", 2)?).await.map_err(text)?;
    let current = version(&store, "run-1").await?;
    let run = StoredRun { state: state("run-1", 2)?, version: current, claimed: false };
    let claim = store.claim_run("run-1", stale).await.map_err(text)?;
    same("stale claim", &claim, &RunClaim::Conflict(run.clone()))?;
    let claim = store.claim_run("run-1", current).await.map_err(text)?;
    same("current claim", &claim, &RunClaim::Ok(StoredRun { claimed: true, ..run }))
}

async fn pending_for<S: ApprovalStore>(store: S) -> Result<(), String> {
    let records = requests(&[
        json!({ "requestId": "r30", "createdAt": 30 }),
        json!({ "requestId": "r10", "createdAt": 10, "assignees": ["bob", "ana"] }),
        json!({ "requestId": "r20", "createdAt": 20, "assignees": ["bob"], "runId": "run-2" }),
        json!({ "requestId": "r5", "createdAt": 5 }),
        json!({ "requestId": "r15", "createdAt": 15, "expiresAt": 1 }),
    ])?;
    put_all(&store, &records).await?;
    answer(&store, "r5", 0, &json!({ "status": "denied", "answeredBy": "ana" })).await?;
    let ana = ids(pending(&store, Some("ana")).await?);
    same("pending_for ana", &ana, &names(&["r10", "r15", "r30"]))?;
    let all = ids(pending(&store, None).await?);
    same("pending_for all", &all, &names(&["r10", "r15", "r20", "r30"]))?;
    let nobody = ids(pending(&store, Some("nobody")).await?);
    same("pending_for nobody", &nobody, &names(&[]))
}

async fn every_record<S: ApprovalStore>(store: S) -> Result<(), String> {
    let records = requests(&[
        json!({ "requestId": "b" }),
        json!({ "requestId": "c", "runId": "run-2" }),
        json!({ "requestId": "a", "status": "approved" }),
    ])?;
    put_all(&store, &records).await?;
    same("for_run run-1", &ids(for_run(&store, "run-1").await?), &names(&["a", "b"]))?;
    same("for_run of an unknown run", &ids(for_run(&store, "unknown").await?), &names(&[]))
}

/// The approval store contract cases. `make_store()` returns a fresh, empty store; each case calls
/// it once. Expiry is not the store's: it lists a pending record whatever its `expires_at`.
pub fn approval_store_contract<S, F>(make_store: F) -> Vec<ContractCase>
where
    S: ApprovalStore + 'static,
    F: Fn() -> S + Send + Sync + 'static,
{
    let make = Arc::new(make_store);
    vec![
        case(
            "put: stores a new record, and returns conflict with the stored record for an existing requestId, without overwriting it",
            &make,
            put_conflict,
        ),
        case(
            "put: keeps the effect and the requestReason, through answer and every read, apart from the answer reason",
            &make,
            effect_and_reason,
        ),
        case(
            "answer: keeps the elicitation, and the content and action of the answer, through put, answer and every read",
            &make,
            elicitation,
        ),
        case("put: keeps outcomeUnknown, through answer and every read", &make, outcome_unknown),
        case(
            "answer: with the current version, applies the update and increments the version",
            &make,
            current_version,
        ),
        case(
            "answer: compare-and-set: a stale version returns conflict with the stored record and changes nothing",
            &make,
            stale_answer,
        ),
        case("answer: an unknown requestId returns missing", &make, unknown_answer),
        case(
            "saveRun: loadRun returns the latest state, unclaimed, with a new version on each save",
            &make,
            save_run,
        ),
        case(
            "claimRun: a second claimRun on the same version returns conflict, and an unknown run returns missing",
            &make,
            second_claim,
        ),
        case(
            "claimRun: compare-and-set: a stale version returns conflict, and the current version claims the run",
            &make,
            stale_claim,
        ),
        case(
            "pendingFor: lists pending records by createdAt, for one assignee or all, expired or not",
            &make,
            pending_for,
        ),
        case("forRun: lists every record of the run, and only those", &make, every_record),
    ]
}
