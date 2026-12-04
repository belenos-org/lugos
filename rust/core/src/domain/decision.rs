// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Hook decisions, approval requests and their answers.

use super::json::{JsonSchema, present};
use super::tool_call::{Effect, ToolCall};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// A point where middleware is consulted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub enum HookName {
    /// Before a model call.
    BeforeModel,
    /// After a model reply.
    AfterModel,
    /// Before a tool call runs.
    BeforeTool,
    /// After a tool call settles.
    AfterTool,
}

/// What a tool asks the user, with MCP's field names; lugos does not read `requested_schema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Elicitation {
    /// The question.
    pub message: String,
    /// The schema of the expected answer.
    pub requested_schema: JsonSchema,
}

/// The idempotency key of a tool call that may have run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutcomeUnknown {
    /// The key, `runId:step:index`.
    pub key: String,
}

/// A request for an outside answer, answered by `request_id` when the run resumes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    /// The request's id.
    pub request_id: String,
    /// Why the run asks.
    pub reason: String,
    /// The tool call it is about, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call: Option<ToolCall>,
    /// The tool's effect, for a request about a tool call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect: Option<Effect>,
    /// The question, when the request asks the user rather than for an approval.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elicitation: Option<Elicitation>,
    /// A returned ask's opaque state; `Some(Value::Null)` for JSON `null`, never for a client.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub carry: Option<Value>,
    /// Set when the call may have run: approving it runs it again with the same key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome_unknown: Option<OutcomeUnknown>,
}

/// How a user declined an elicitation, in MCP's words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DenialAction {
    /// The user declined.
    Decline,
    /// The user cancelled.
    Cancel,
}

/// A human's answer to an approval request. `input` and `content` are `Some(Value::Null)` for
/// JSON `null` and `None` when absent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "answer", rename_all = "lowercase")]
pub enum ApprovalAnswer {
    /// Approved, possibly with an edited tool input, or an elicitation's content.
    Approved {
        /// The edited input of the tool call.
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        input: Option<Value>,
        /// The answer to an elicitation.
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        content: Option<Value>,
    },
    /// Denied, possibly with a reason sent back to the model, or an elicitation's action.
    Denied {
        /// Why.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        /// How an elicitation was declined.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        action: Option<DenialAction>,
    },
}

/// The answers to approval requests, by request id, given when a run resumes.
pub type Approvals = BTreeMap<String, ApprovalAnswer>;

/// What a hook returns. An `Interrupt` asks for an outside answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Decision {
    /// Go on.
    Proceed,
    /// Refuse, with a reason.
    Deny {
        /// Why.
        reason: String,
    },
    /// Go on, with feedback for the model.
    Guide {
        /// The feedback.
        feedback: String,
    },
    /// Pause the run for an outside answer.
    Interrupt {
        /// Why.
        reason: String,
    },
}
