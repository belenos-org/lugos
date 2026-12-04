// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The approval store's records: one approval request and its answer.

use crate::domain::decision::{Elicitation, OutcomeUnknown};
use crate::domain::json::present;
use crate::domain::tool_call::Effect;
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
