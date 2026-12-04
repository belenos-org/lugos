// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The approval store port and its records: one approval request and its answer.

use super::BoxError;
use crate::domain::decision::{Elicitation, OutcomeUnknown};
use crate::domain::json::present;
use crate::domain::run_state::SerializedRunState;
use crate::domain::tool_call::Effect;
use futures::future::BoxFuture;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// `Pending` moves to exactly one terminal status, which never changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalStatus {
    /// Not answered yet.
    Pending,
    /// Approved.
    Approved,
    /// Approved with an edited input.
    Edited,
    /// Denied.
    Denied,
    /// Not answered in time.
    Expired,
}

/// An elicitation's answer, in MCP's words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ElicitationAction {
    /// The user answered.
    Accept,
    /// The user declined.
    Decline,
    /// The user cancelled.
    Cancel,
}

/// One approval request and its answer: the audit trail. Times are milliseconds from the clock.
/// `input`, `edited_input` and `content` are `Some(Value::Null)` for JSON `null`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRecord {
    /// The request's id.
    pub request_id: String,
    /// The run's id.
    pub run_id: String,
    /// The tool call's id; absent for a middleware interrupt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call_id: Option<String>,
    /// The tool's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    /// The tool call's input.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub input: Option<Value>,
    /// The tool's effect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<Effect>,
    /// Who may answer.
    pub assignees: Vec<String>,
    /// When the request was made.
    pub created_at: u64,
    /// When it expires.
    pub expires_at: u64,
    /// Its status.
    pub status: ApprovalStatus,
    /// Who answered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_by: Option<String>,
    /// When.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_at: Option<u64>,
    /// The answer's reason.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The request's own reason.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_reason: Option<String>,
    /// The input the approver edited.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub edited_input: Option<Value>,
    /// The question of an elicitation request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elicitation: Option<Elicitation>,
    /// The elicitation's answer.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub content: Option<Value>,
    /// The elicitation's action.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<ElicitationAction>,
    /// The key of a tool call that may have run, whose retry this request decides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome_unknown: Option<OutcomeUnknown>,
    /// Incremented by the store on each accepted answer.
    pub version: u64,
}

/// The fields an answer sets on a record: its status, and what the approver gave. Start from
/// [`ApprovalUpdate::new`] and assign fields.
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub struct ApprovalUpdate {
    /// The new status.
    pub status: ApprovalStatus,
    /// Who answered.
    pub answered_by: Option<String>,
    /// When.
    pub answered_at: Option<u64>,
    /// Why.
    pub reason: Option<String>,
    /// The edited input; `Some(Value::Null)` is a value.
    pub edited_input: Option<Value>,
    /// The elicitation's answer; `Some(Value::Null)` is a value.
    pub content: Option<Value>,
    /// The elicitation's action.
    pub action: Option<ElicitationAction>,
}

impl ApprovalUpdate {
    /// An update to `status`, setting nothing else.
    #[must_use]
    pub fn new(status: ApprovalStatus) -> Self {
        Self {
            status,
            answered_by: None,
            answered_at: None,
            reason: None,
            edited_input: None,
            content: None,
            action: None,
        }
    }
}

/// An interrupted run's state as the approval store keeps it, with its version.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredRun {
    /// The state.
    pub state: SerializedRunState,
    /// Incremented by each claim.
    pub version: u64,
    /// Whether a resume claimed it.
    pub claimed: bool,
}

/// The answer to a write of a record: written, or the version moved.
#[derive(Debug, Clone, PartialEq)]
pub enum ApprovalWrite {
    /// Written: the record as stored.
    Ok(ApprovalRecord),
    /// Not written: the current record.
    Conflict(ApprovalRecord),
}

/// The answer to claiming a stored run: claimed, already claimed or moved, or no such run.
#[derive(Debug, Clone, PartialEq)]
pub enum RunClaim {
    /// Claimed.
    Ok(StoredRun),
    /// Not claimed: the current stored run.
    Conflict(StoredRun),
    /// No stored run has that id.
    Missing,
}

/// Stores approval requests, their answers and the interrupted runs they belong to.
pub trait ApprovalStore: Send + Sync {
    /// Stores the state of an interrupted run.
    fn save_run<'a>(
        &'a self,
        run_id: &'a str,
        state: SerializedRunState,
    ) -> BoxFuture<'a, Result<(), BoxError>>;

    /// The stored state of a run, if any.
    fn load_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<StoredRun>, BoxError>>;

    /// Claims a stored run at `version`, so that one resume runs it.
    fn claim_run<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
    ) -> BoxFuture<'a, Result<RunClaim, BoxError>>;

    /// Stores a new record, unless one with its request id exists.
    fn put(&self, record: ApprovalRecord) -> BoxFuture<'_, Result<ApprovalWrite, BoxError>>;

    /// The record of a request, if any.
    fn get<'a>(
        &'a self,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<ApprovalRecord>, BoxError>>;

    /// Answers a pending record at `version`; `None` when no record has that id.
    fn answer<'a>(
        &'a self,
        request_id: &'a str,
        version: u64,
        update: ApprovalUpdate,
    ) -> BoxFuture<'a, Result<Option<ApprovalWrite>, BoxError>>;

    /// The pending records an assignee may answer; every pending record when `None`.
    fn pending_for<'a>(
        &'a self,
        assignee: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>>;

    /// Every record of a run.
    fn for_run<'a>(
        &'a self,
        run_id: &'a str,
    ) -> BoxFuture<'a, Result<Vec<ApprovalRecord>, BoxError>>;
}
