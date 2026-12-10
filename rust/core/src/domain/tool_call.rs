// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Tool calls and their results.

use super::decision::Elicitation;
use super::json::required;
use super::messages::UserPart;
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

/// What a tool result holds: a value, an error, a denial or tool content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[non_exhaustive]
pub enum ToolResultKind {
    /// The tool's value.
    Value,
    /// A tool error `{ code, message }`.
    Error,
    /// A denial `{ code, message }`.
    Denied,
    /// Tool content: the JSON value in `output` and the parts in `content`.
    Content,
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
    /// The parts of tool content: set exactly when `kind` is `Content`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<Vec<UserPart>>,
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

/// A coded error, as a tool returns it to produce the result `{ code, message }` without failing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolError {
    /// The code.
    pub code: ToolErrorCode,
    /// The message sent back to the model.
    pub message: String,
}

impl ToolError {
    /// A coded error.
    pub fn new(code: ToolErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

/// A question a tool returns to ask the user; an approved resume runs the call again with the
/// answer.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolElicitation {
    /// The question.
    pub elicitation: Elicitation,
    /// Opaque state the tool gets back as its context's `carry` when the resumed call runs again;
    /// `Some(Value::Null)` is a value.
    pub carry: Option<Value>,
}

impl ToolElicitation {
    /// A question with no state to carry.
    #[must_use]
    pub fn new(elicitation: Elicitation) -> Self {
        Self { elicitation, carry: None }
    }

    /// The same question, carrying `carry` to the resumed call.
    #[must_use]
    pub fn with_carry(mut self, carry: Value) -> Self {
        self.carry = Some(carry);
        self
    }
}
