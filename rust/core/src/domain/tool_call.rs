// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Tool calls and their results.

use super::json::required;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What a tool does to the world.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum Effect {
    /// It only reads.
    Read,
    /// It changes the caller's own data.
    Write,
    /// It acts outside the caller's systems.
    External,
}

/// One request by the model to run a tool. `input` is the JSON text the model sent, unmodified.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    /// The tool call's id.
    pub call_id: String,
    /// The tool's name.
    pub name: String,
    /// The input, as the JSON text the model sent.
    pub input: String,
}

/// What a tool result holds: a value, an error or a denial.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolResultKind {
    /// The tool's value.
    Value,
    /// A tool error `{ code, message }`.
    Error,
    /// A denial `{ code, message }`.
    Denied,
}

/// The answer to one tool call. Always untrusted content.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResult {
    /// The tool call's id.
    pub call_id: String,
    /// The tool's name.
    pub name: String,
    /// What `output` holds.
    pub kind: ToolResultKind,
    /// The value, or for an error or a denial a tool error `{ code, message }`.
    #[serde(deserialize_with = "required")]
    pub output: Value,
}

/// The code of a tool error.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum ToolErrorCode {
    /// The input failed validation.
    InputInvalid,
    /// The tool's output was not JSON.
    OutputInvalid,
    /// The tool took too long.
    ToolTimeout,
    /// The tool failed.
    ToolFailed,
    /// The model called a tool the agent does not have.
    UnknownTool,
    /// The model called a tool the step did not offer.
    ToolNotOffered,
    /// A hook or an approver denied the call.
    Denied,
    /// The call may have run and its outcome is unknown.
    ToolOutcomeUnknown,
}
