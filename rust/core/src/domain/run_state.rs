// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The serialized state of a run, from which it resumes.

use super::decision::ApprovalRequest;
use super::json::required;
use super::messages::Message;
use super::tool_call::{ToolCall, ToolResult};
use super::usage::Usage;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One finished run of a conversation: its input text and its decided output.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationExchange {
    /// The run's id.
    pub run_id: String,
    /// The run's input text.
    pub input: String,
    /// The run's output.
    #[serde(deserialize_with = "required")]
    pub output: Value,
}

/// The save points that write a checkpoint: a new run's first state, before a model call, a reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckpointPoint {
    /// A new run's first state.
    Created,
    /// Before a model call.
    Model,
    /// After a reply.
    Reply,
}

/// The end tool's value recorded before an interrupt; `value` may be JSON `null`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EndOutput {
    /// The value.
    #[serde(deserialize_with = "required")]
    pub value: Value,
}

/// The conversation a run belongs to, and its input text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunConversation {
    /// The conversation's id.
    pub id: String,
    /// The run's input text.
    pub input: String,
}

/// The save point a checkpoint was written at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    /// The save point.
    pub point: CheckpointPoint,
}

/// The versioned, JSON-safe projection of a run, from which it resumes; `version` is 1.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedRunState {
    /// The form's version: 1.
    pub version: u64,
    /// The run's id.
    pub run_id: String,
    /// The agent's name.
    pub agent: String,
    /// The conversation so far.
    pub messages: Vec<Message>,
    /// The current step.
    pub step: u64,
    /// The usage so far.
    pub usage: Usage,
    /// The tool calls of the batch not yet settled.
    pub pending_tool_calls: Vec<ToolCall>,
    /// The results of the batch already settled.
    pub tool_results: Vec<ToolResult>,
    /// The requests the run waits for.
    pub approvals: Vec<ApprovalRequest>,
    /// The end tool's value recorded before the interrupt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_output: Option<EndOutput>,
    /// The conversation the run belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<RunConversation>,
    /// The save point of a checkpoint; an interrupt state has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved: Option<Saved>,
}
