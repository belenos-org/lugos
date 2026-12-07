// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The audited desk (ADR 0017, section 6): every recorded request, every answer (refused ones
//! included), every claim, refusal and release gives an entry. `get`, `queue` and `run_agent`
//! pass through.

use super::audit::AuditOptions;
use crate::domain::audit::{AuditEntry, entry, name_of, reason_of, record_ids};
use lugos_core::{
    AgentEvent, ApprovalAnswer, ApprovalRecord, ApprovalWrite, BoxError, ElicitationAction,
    LugosError, SavePort,
};
use lugos_hitl::{AnswerInput, AnswerOutcome, ApprovalDesk, RecordOptions, ResumeReadiness};
use std::sync::Arc;

/// A desk whose decisions give audit entries; made by [`audited_desk`].
pub struct AuditedDesk {
    desk: Arc<ApprovalDesk>,
    options: AuditOptions,
}

/// `desk`, auditing each request it records (`approval.requested`, the asker as actor), each
/// answer it receives (`approval.answered`, the answering actor), each claim (`run.claimed`) or
/// refusal (`resume.refused`) of `resume_options`, and each `release`. A durable desk stays
/// durable. When the sink refuses `run.claimed`, the claim is released and `resume_options`
/// fails with `AuditFailed`; the other methods fail with it after their operation took effect.
#[must_use]
pub fn audited_desk(desk: Arc<ApprovalDesk>, options: AuditOptions) -> AuditedDesk {
    AuditedDesk { desk, options }
}

impl AuditedDesk {
    async fn send(&self, fields: AuditEntry) -> Result<(), BoxError> {
        Ok(self.options.send(fields, self.options.tenant.as_deref()).await?)
    }

    /// The desk's save port of a new run, unaudited: the audited agent audits the run.
    ///
    /// # Errors
    ///
    /// The desk's errors.
    pub fn durable_run(&self) -> Result<Arc<dyn SavePort>, LugosError> {
        self.desk.durable_run()
    }

    /// Records the requests, as [`ApprovalDesk::record`], then gives one `approval.requested`
    /// entry per write.
    ///
    /// # Errors
    ///
    /// The desk's errors, or `AuditFailed`.
    pub async fn record(
        &self,
        events: &[AgentEvent],
        options: &RecordOptions,
    ) -> Result<Vec<ApprovalWrite>, BoxError> {
        let writes = self.desk.record(events, options).await?;
        for write in &writes {
            let (outcome, record) = match write {
                ApprovalWrite::Ok(record) => ("ok", record),
                ApprovalWrite::Conflict(record) => ("conflict", record),
            };
            let mut fields = entry("approval.requested");
            record_ids(&mut fields, record);
            fields.actor.clone_from(&options.asker);
            fields.outcome = Some(outcome.to_owned());
            fields.reason = reason_of(self.options.content(), record.request_reason.as_deref());
            self.send(fields).await?;
        }
        Ok(writes)
    }

    /// The record as read now, unaudited.
    ///
    /// # Errors
    ///
    /// The desk's errors.
    pub async fn get(&self, request_id: &str) -> Result<Option<ApprovalRecord>, BoxError> {
        self.desk.get(request_id).await
    }

    /// Answers a request, as [`ApprovalDesk::answer`], then gives an `approval.answered` entry
    /// whatever the outcome.
    ///
    /// # Errors
    ///
    /// The desk's errors, or `AuditFailed` once the answer took effect.
    pub async fn answer(
        &self,
        request_id: &str,
        input: AnswerInput,
    ) -> Result<AnswerOutcome, BoxError> {
        let actor = input.actor.clone();
        let denied = match &input.answer {
            ApprovalAnswer::Denied { reason, .. } => reason.clone(),
            ApprovalAnswer::Approved { .. } => None,
        };
        let answered = self.desk.answer(request_id, input).await?;
        let mut fields = entry("approval.answered");
        let (record, written) = match &answered {
            AnswerOutcome::Ok { record } => (Some(record), Some(record)),
            AnswerOutcome::Conflict { record } | AnswerOutcome::Expired { record } => {
                (Some(record), None)
            }
            _ => (None, None),
        };
        match record {
            Some(record) => record_ids(&mut fields, record),
            None => fields.request_id = Some(request_id.to_owned()),
        }
        fields.actor = Some(actor);
        fields.outcome = match written {
            Some(written) => name_of(&written.status),
            None => name_of(&answered),
        };
        let action = written.and_then(|written| written.action);
        fields.code =
            action.filter(|action| *action != ElicitationAction::Accept).as_ref().and_then(name_of);
        fields.reason = reason_of(self.options.content(), denied.as_deref());
        self.send(fields).await?;
        Ok(answered)
    }

    /// The options to resume a run with, as [`ApprovalDesk::resume_options`]: a claim gives
    /// `run.claimed`, a refusal `resume.refused` with its reason.
    ///
    /// # Errors
    ///
    /// The desk's errors, or `AuditFailed`: a refused claim is released first.
    pub async fn resume_options(
        &self,
        run_id: &str,
        agent: Option<&str>,
    ) -> Result<ResumeReadiness, BoxError> {
        let readiness = self.desk.resume_options(run_id, agent).await?;
        let code = match &readiness {
            ResumeReadiness::Ready { version, .. } => {
                let claimed =
                    AuditEntry { run_id: Some(run_id.to_owned()), ..entry("run.claimed") };
                if let Err(error) = self.send(claimed).await {
                    self.desk.release(run_id, *version).await?;
                    return Err(error);
                }
                return Ok(readiness);
            }
            ResumeReadiness::Pending { .. } => "pending",
            ResumeReadiness::Claimed => "claimed",
            ResumeReadiness::Unrecorded { .. } => "unrecorded",
            ResumeReadiness::Ended { .. } => "ended",
            _ => "missing",
        };
        let refused = AuditEntry {
            run_id: Some(run_id.to_owned()),
            code: Some(code.to_owned()),
            ..entry("resume.refused")
        };
        self.send(refused).await?;
        Ok(readiness)
    }

    /// Gives up a claim, as [`ApprovalDesk::release`], then gives `run.released`.
    ///
    /// # Errors
    ///
    /// The desk's errors, or `AuditFailed` once the claim was released.
    pub async fn release(&self, run_id: &str, version: u64) -> Result<(), BoxError> {
        self.desk.release(run_id, version).await?;
        self.send(AuditEntry { run_id: Some(run_id.to_owned()), ..entry("run.released") }).await
    }

    /// The name of the run's agent, unaudited.
    ///
    /// # Errors
    ///
    /// The desk's errors.
    pub async fn run_agent(&self, run_id: &str) -> Result<Option<String>, BoxError> {
        self.desk.run_agent(run_id).await
    }

    /// The assignee's pending requests, unaudited.
    ///
    /// # Errors
    ///
    /// The desk's errors.
    pub async fn queue(&self, assignee: &str) -> Result<Vec<ApprovalRecord>, BoxError> {
        self.desk.queue(assignee).await
    }
}
