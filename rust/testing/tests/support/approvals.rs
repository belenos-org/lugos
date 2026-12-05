// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! An application's approval store, held in two lists, and the stores that break one rule of the
//! approval store contract each, as the reference's `mapApprovalStore` and its edits.

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    ApprovalRecord, ApprovalStatus, ApprovalStore, ApprovalUpdate, ApprovalWrite, BoxError,
    RunClaim, SerializedRunState, StoredRun,
};
use std::sync::Mutex;

/// A field a planted store drops from the records it is given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Field {
    Effect,
    RequestReason,
    Elicitation,
    Content,
    Action,
    OutcomeUnknown,
}

/// The rule a planted approval store breaks; `None` follows every rule of the port.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Break {
    None,
    /// Answers and claims with whatever version it holds, ignoring the caller's.
    VersionBlind,
    /// Lets a claimed run be claimed again on the same version.
    Reclaims,
    /// Drops the field on `put`; an elicitation field is also dropped from each answered record.
    Drops(Field),
    /// Answers `ok` to a `put` of an existing request id, storing nothing.
    PutHidesConflict,
    /// Returns the answered record with the caller's version, not the incremented one.
    AnswerKeepsVersion,
    /// Answers a conflict with another record for an unknown request id.
    AnswerMissingAsConflict,
    /// Keeps the first saved state of a run.
    SavesOnce,
    /// Claims a run whose version matches, claimed or not, without storing the claim.
    ClaimsWithoutStoring,
    /// Lists pending records newest first.
    PendingReversed,
    /// Lists no record of any run.
    ForRunEmpty,
}

/// An approval store over two lists, kept in the order their ids were first written.
pub struct MapApprovalStore {
    runs: Mutex<Vec<(String, StoredRun)>>,
    records: Mutex<Vec<ApprovalRecord>>,
    versions: Mutex<u64>,
    plant: Break,
}

impl MapApprovalStore {
    pub fn new(plant: Break) -> Self {
        Self {
            runs: Mutex::default(),
            records: Mutex::default(),
            versions: Mutex::default(),
            plant,
        }
    }

    fn run(&self, run_id: &str) -> Option<StoredRun> {
        let runs = self.runs.lock().expect("lock");
        runs.iter().find(|(id, _)| id == run_id).map(|(_, run)| run.clone())
    }

    fn set_run(&self, run_id: &str, run: StoredRun) {
        let mut runs = self.runs.lock().expect("lock");
        match runs.iter_mut().find(|(id, _)| id == run_id) {
            Some(held) => held.1 = run,
            None => runs.push((run_id.to_owned(), run)),
        }
    }

    fn record(&self, request_id: &str) -> Option<ApprovalRecord> {
        let records = self.records.lock().expect("lock");
        records.iter().find(|record| record.request_id == request_id).cloned()
    }

    fn set_record(&self, record: ApprovalRecord) {
        let mut records = self.records.lock().expect("lock");
        match records.iter_mut().find(|held| held.request_id == record.request_id) {
            Some(held) => *held = record,
            None => records.push(record),
        }
    }

    fn dropped(&self, mut record: ApprovalRecord, answered: bool) -> ApprovalRecord {
        let Break::Drops(field) = self.plant else { return record };
        match field {
            Field::Effect if !answered => record.effect = None,
            Field::RequestReason if !answered => record.request_reason = None,
            Field::OutcomeUnknown if !answered => record.outcome_unknown = None,
            Field::Elicitation => record.elicitation = None,
            Field::Content => record.content = None,
            Field::Action => record.action = None,
            _ => {}
        }
        record
    }
}

fn apply(record: &mut ApprovalRecord, update: ApprovalUpdate) {
    record.status = update.status;
    record.answered_by = update.answered_by.or(record.answered_by.take());
    record.answered_at = update.answered_at.or(record.answered_at);
    record.reason = update.reason.or(record.reason.take());
    record.edited_input = update.edited_input.or(record.edited_input.take());
    record.content = update.content.or(record.content.take());
    record.action = update.action.or(record.action);
}

impl ApprovalStore for MapApprovalStore {
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        async move {
            if self.plant == Break::SavesOnce && self.run(run_id).is_some() {
                return Ok(());
            }
            let version = {
                let mut versions = self.versions.lock().expect("lock");
                *versions += 1;
                *versions
            };
            self.set_run(run_id, StoredRun { state, version, claimed: false });
            Ok(())
        }
        .boxed()
    }

    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<StoredRun>, BoxError>> {
        async move { Ok(self.run(run_id)) }.boxed()
    }

    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
    ) -> BoxFuture<'a, Result<RunClaim, BoxError>> {
        async move {
            let Some(run) = self.run(run_id) else { return Ok(RunClaim::Missing) };
            let version = if self.plant == Break::VersionBlind { run.version } else { version };
            if self.plant == Break::ClaimsWithoutStoring {
                return Ok(if run.version == version {
                    RunClaim::Ok(StoredRun { claimed: true, ..run })
                } else {
                    RunClaim::Conflict(run)
                });
            }
            let reclaimed = self.plant == Break::Reclaims && run.version == version;
            if (run.claimed && !reclaimed) || run.version != version {
                return Ok(RunClaim::Conflict(run));
            }
            let claimed = StoredRun { claimed: true, ..run };
            self.set_run(run_id, claimed.clone());
            Ok(RunClaim::Ok(claimed))
        }
        .boxed()
    }

    fn put(&self, record: ApprovalRecord) -> BoxFuture<'_, Result<ApprovalWrite, BoxError>> {
        async move {
            let record = self.dropped(record, false);
            if let Some(stored) = self.record(&record.request_id) {
                return Ok(if self.plant == Break::PutHidesConflict {
                    ApprovalWrite::Ok(record)
                } else {
                    ApprovalWrite::Conflict(stored)
                });
            }
            self.set_record(record.clone());
            Ok(ApprovalWrite::Ok(record))
        }
        .boxed()
    }

    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>> {
        async move { Ok(self.record(request_id)) }.boxed()
    }

    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
    ) -> BoxFuture<'a, Result<Option<ApprovalWrite>, BoxError>> {
        async move {
            let Some(mut record) = self.record(request_id) else {
                return Ok((self.plant == Break::AnswerMissingAsConflict)
                    .then(|| ApprovalWrite::Conflict(planted_record())));
            };
            let version = if self.plant == Break::VersionBlind { record.version } else { version };
            if record.version != version {
                return Ok(Some(ApprovalWrite::Conflict(record)));
            }
            apply(&mut record, update);
            record.version = version + 1;
            self.set_record(record.clone());
            if self.plant == Break::AnswerKeepsVersion {
                record.version = version;
            }
            Ok(Some(ApprovalWrite::Ok(self.dropped(record, true))))
        }
        .boxed()
    }

    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        async move {
            let mut pending: Vec<ApprovalRecord> = self
                .records
                .lock()
                .expect("lock")
                .iter()
                .filter(|record| record.status == ApprovalStatus::Pending)
                .filter(|record| {
                    assignee.is_none_or(|who| record.assignees.iter().any(|a| a == who))
                })
                .cloned()
                .collect();
            pending.sort_by_key(|record| record.created_at);
            if self.plant == Break::PendingReversed {
                pending.reverse();
            }
            Ok(pending)
        }
        .boxed()
    }

    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>> {
        async move {
            if self.plant == Break::ForRunEmpty {
                return Ok(Vec::new());
            }
            let records = self.records.lock().expect("lock");
            Ok(records.iter().filter(|record| record.run_id == run_id).cloned().collect())
        }
        .boxed()
    }
}

/// The record a planted store answers in place of `missing`.
fn planted_record() -> ApprovalRecord {
    ApprovalRecord {
        request_id: "planted".to_owned(),
        run_id: "planted".to_owned(),
        call_id: None,
        tool_name: None,
        input: None,
        effect: None,
        assignees: Vec::new(),
        created_at: 0,
        expires_at: 0,
        status: ApprovalStatus::Pending,
        answered_by: None,
        answered_at: None,
        reason: None,
        request_reason: None,
        edited_input: None,
        elicitation: None,
        content: None,
        action: None,
        outcome_unknown: None,
        version: 0,
    }
}
