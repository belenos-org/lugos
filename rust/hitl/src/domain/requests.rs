// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The pure rules of approval requests (ADR 0004, section 4): records from interrupts, expiry read
//! from the clock's time, idempotent answers, and the answers a run resumes with.

use crate::domain::elicitation::check_elicitation;
use lugos_core::{
    AgentEvent, ApprovalAnswer, ApprovalRecord, ApprovalRequest, ApprovalStatus, ApprovalUpdate,
    Approvals, DenialAction, ElicitationAction, LugosError, SerializedRunState,
};
use serde::{Deserialize, Serialize};

use serde_json::Value;

/// Who may answer the requests of an interrupt, and how long they stay answerable. An
/// elicitation request is assigned to its `asker` alone, the user it asks; recording one needs
/// `asker`. Start from [`RecordOptions::new`] and assign fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct RecordOptions {
    /// Who may answer.
    pub assignees: Vec<String>,
    /// Milliseconds from the time of `record`, at least 1; a request expires once `expires_at`
    /// is reached.
    pub ttl_ms: u64,
    /// The user an elicitation asks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asker: Option<String>,
}

impl RecordOptions {
    /// Requests answerable by `assignees` for `ttl_ms` milliseconds, with no asker.
    pub fn new<S: Into<String>>(assignees: impl IntoIterator<Item = S>, ttl_ms: u64) -> Self {
        Self { assignees: assignees.into_iter().map(Into::into).collect(), ttl_ms, asker: None }
    }
}

/// A human's answer, with the actor recorded as `answered_by`. Its JSON form is the answer's
/// with an `actor` field: `{ "actor": "ana", "answer": "approved" }`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnswerInput {
    /// Who answers.
    pub actor: String,
    /// The answer.
    #[serde(flatten)]
    pub answer: ApprovalAnswer,
}

/// The outcome of [`crate::ApprovalDesk::answer`]: `Conflict` and `Expired` carry the record as read;
/// `Invalid` and `Forbidden` wrote nothing. Its JSON form is the reference's: `{ "kind", "record"? }`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AnswerOutcome {
    /// Written, or the same answer again: the record.
    Ok {
        /// The record.
        record: ApprovalRecord,
    },
    /// Another answer stands: the record as read.
    Conflict {
        /// The record.
        record: ApprovalRecord,
    },
    /// The request expired: the record as read.
    Expired {
        /// The record.
        record: ApprovalRecord,
    },
    /// No such request.
    Missing,
    /// The answer does not fit its request; nothing was written.
    Invalid,
    /// The actor may not answer this elicitation; nothing was written.
    Forbidden,
}

/// The interrupts among a run's events, as `(request, state)`; they must share one run.
pub(crate) fn interrupts_of(
    events: &[AgentEvent],
) -> Result<Vec<(&ApprovalRequest, &SerializedRunState)>, LugosError> {
    let found: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Interrupt { request, state } => Some((request, &**state)),
            _ => None,
        })
        .collect();
    if found.windows(2).any(|pair| pair[0].1.run_id != pair[1].1.run_id) {
        return Err(LugosError::config("record takes the interrupts of one run at a time"));
    }
    Ok(found)
}

/// One pending record per interrupt, created at `now`, with the request's effect and reason.
pub(crate) fn new_records(
    interrupts: &[(&ApprovalRequest, &SerializedRunState)],
    options: &RecordOptions,
    now: u64,
) -> Result<Vec<ApprovalRecord>, LugosError> {
    if options.ttl_ms == 0 {
        return Err(LugosError::config("ttlMs must be a positive number of milliseconds, not 0"));
    }
    interrupts
        .iter()
        .map(|(request, state)| {
            let assignees = match (&request.elicitation, &options.asker) {
                (None, _) => options.assignees.clone(),
                (Some(_), Some(asker)) => vec![asker.clone()],
                (Some(_), None) => {
                    return Err(LugosError::config("an elicitation is recorded with asker"));
                }
            };
            let call = request.call.as_ref();
            Ok(ApprovalRecord {
                request_id: request.request_id.clone(),
                run_id: state.run_id.clone(),
                call_id: call.map(|call| call.call_id.clone()),
                tool_name: call.map(|call| call.name.clone()),
                input: call.map(|call| parsed(&call.input)),
                effect: request.effect,
                assignees,
                created_at: now,
                expires_at: now.saturating_add(options.ttl_ms),
                status: ApprovalStatus::Pending,
                answered_by: None,
                answered_at: None,
                reason: None,
                request_reason: Some(request.reason.clone()),
                edited_input: None,
                elicitation: request.elicitation.clone(),
                content: None,
                action: None,
                outcome_unknown: request.outcome_unknown.clone(),
                version: 0,
            })
        })
        .collect()
}

/// The model's input as JSON, or its text when it does not parse.
fn parsed(input: &str) -> Value {
    serde_json::from_str(input).unwrap_or_else(|_| Value::String(input.to_owned()))
}

/// The record as read at `now`: a pending request past its `expires_at` reads as `Expired`.
pub(crate) fn read_at(mut record: ApprovalRecord, now: u64) -> ApprovalRecord {
    if record.status == ApprovalStatus::Pending && now >= record.expires_at {
        record.status = ApprovalStatus::Expired;
    }
    record
}

/// What an answer does to a record read at `now`: the update to write, or the outcome without a
/// write. An elicitation answered by anyone but its assignees is `Forbidden`; an answer that does
/// not fit its request (see `fits`) is `Invalid`.
pub(crate) fn decide_answer(
    record: ApprovalRecord,
    input: &AnswerInput,
    now: u64,
) -> Result<ApprovalUpdate, AnswerOutcome> {
    if record.elicitation.is_some() && !record.assignees.contains(&input.actor) {
        return Err(AnswerOutcome::Forbidden);
    }
    if !fits(&record, &input.answer) {
        return Err(AnswerOutcome::Invalid);
    }
    let update = update_for(input, now);
    match record.status {
        ApprovalStatus::Pending => Ok(update),
        ApprovalStatus::Expired => Err(AnswerOutcome::Expired { record }),
        _ => {
            let same = record.status == update.status
                && record.answered_by == update.answered_by
                && record.action == update.action
                && record.edited_input == update.edited_input
                && record.content == update.content;
            Err(if same {
                AnswerOutcome::Ok { record }
            } else {
                AnswerOutcome::Conflict { record }
            })
        }
    }
}

/// An elicitation is approved with `content` that its form accepts and no `input`, or denied;
/// any other request takes neither `content` nor `action`, and an unknown outcome no `input`.
fn fits(record: &ApprovalRecord, answer: &ApprovalAnswer) -> bool {
    match (answer, &record.elicitation) {
        (ApprovalAnswer::Denied { action, .. }, elicitation) => {
            elicitation.is_some() || action.is_none()
        }
        (ApprovalAnswer::Approved { input: Some(_), .. }, _)
            if record.outcome_unknown.is_some() =>
        {
            false
        }
        (ApprovalAnswer::Approved { content, .. }, None) => content.is_none(),
        (ApprovalAnswer::Approved { input, content }, Some(elicitation)) => {
            input.is_none()
                && content.as_ref().is_some_and(|content| {
                    check_elicitation(&elicitation.requested_schema, content).is_empty()
                })
        }
    }
}

/// A declined or cancelled elicitation keeps MCP's `action`, with reason `declined` or
/// `cancelled`.
fn update_for(input: &AnswerInput, now: u64) -> ApprovalUpdate {
    let mut update = match &input.answer {
        ApprovalAnswer::Denied { reason, action } => {
            let mut update = ApprovalUpdate::new(ApprovalStatus::Denied);
            update.reason = reason.clone();
            if let Some(action) = action {
                let (action, reason) = match action {
                    DenialAction::Decline => (ElicitationAction::Decline, "declined"),
                    DenialAction::Cancel => (ElicitationAction::Cancel, "cancelled"),
                };
                update.action = Some(action);
                update.reason = Some(reason.to_owned());
            }
            update
        }
        ApprovalAnswer::Approved { content: Some(content), .. } => {
            let mut update = ApprovalUpdate::new(ApprovalStatus::Approved);
            update.content = Some(content.clone());
            update.action = Some(ElicitationAction::Accept);
            update
        }
        ApprovalAnswer::Approved { input: None, .. } => {
            ApprovalUpdate::new(ApprovalStatus::Approved)
        }
        ApprovalAnswer::Approved { input: Some(input), .. } => {
            let mut update = ApprovalUpdate::new(ApprovalStatus::Edited);
            update.edited_input = Some(input.clone());
            update
        }
    };
    update.answered_by = Some(input.actor.clone());
    update.answered_at = Some(now);
    update
}

/// Whether a resume for `agent` may read the stored run state: always when no agent is named,
/// else only the state that agent recorded. Any other agent reads it as missing.
pub(crate) fn resumable_by(state: &SerializedRunState, agent: Option<&str>) -> bool {
    agent.is_none_or(|agent| state.agent == agent)
}

/// Each request's stored record, or `None` when it has none or one of another run or call.
pub(crate) fn records_for(
    run_id: &str,
    requests: &[ApprovalRequest],
    stored: Vec<Option<ApprovalRecord>>,
) -> Vec<Option<ApprovalRecord>> {
    requests
        .iter()
        .zip(stored)
        .map(|(request, record)| {
            record.filter(|record| {
                record.run_id == run_id
                    && record.call_id.as_deref()
                        == request.call.as_ref().map(|call| call.call_id.as_str())
            })
        })
        .collect()
}

/// The answers a run resumes with, or the records still pending, from `records_for`'s records.
/// A request without a record, or with an expired one, resumes as denied.
pub(crate) fn answers_for(
    requests: &[ApprovalRequest],
    records: &[Option<ApprovalRecord>],
) -> Result<Approvals, Vec<ApprovalRecord>> {
    let pending: Vec<ApprovalRecord> = records
        .iter()
        .flatten()
        .filter(|record| record.status == ApprovalStatus::Pending)
        .cloned()
        .collect();
    if !pending.is_empty() {
        return Err(pending);
    }
    Ok(requests
        .iter()
        .zip(records)
        .map(|(request, record)| (request.request_id.clone(), answer_of(record.as_ref())))
        .collect())
}

fn answer_of(record: Option<&ApprovalRecord>) -> ApprovalAnswer {
    match record {
        Some(record) if record.status == ApprovalStatus::Approved => {
            ApprovalAnswer::Approved { input: None, content: record.content.clone() }
        }
        Some(record) if record.status == ApprovalStatus::Edited => {
            ApprovalAnswer::Approved { input: record.edited_input.clone(), content: None }
        }
        Some(record) if record.status == ApprovalStatus::Expired => {
            ApprovalAnswer::Denied { reason: Some("expired".to_owned()), action: None }
        }
        _ => ApprovalAnswer::Denied {
            reason: record.and_then(|record| record.reason.clone()),
            action: record.and_then(|record| match record.action {
                Some(ElicitationAction::Decline) => Some(DenialAction::Decline),
                Some(ElicitationAction::Cancel) => Some(DenialAction::Cancel),
                _ => None,
            }),
        },
    }
}
