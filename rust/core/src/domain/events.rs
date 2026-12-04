// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The events of a run: the single source of truth of what it did.

use super::decision::{ApprovalRequest, Decision, HookName};
use super::errors::SerializableError;
use super::json::{present, required};
use super::run_state::SerializedRunState;
use super::tool_call::{ToolCall, ToolResult};
use super::usage::Usage;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Why a run finished. A failure ends with `run.error` instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum StopReason {
    /// The model answered without asking for a tool.
    End,
    /// The run reached its step limit.
    MaxSteps,
    /// The run reached a budget limit.
    Budget,
    /// The caller aborted the run.
    Aborted,
    /// The run paused for an answer.
    Interrupted,
    /// A hook denied the run.
    Denied,
}

/// An event of a run. Every variant has the reference's JSON form, tagged by `type`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all_fields = "camelCase")]
#[non_exhaustive]
pub enum AgentEvent {
    /// `run.started`: the run began, with the agent's name and its model's id.
    #[serde(rename = "run.started")]
    RunStarted {
        /// The run's id.
        run_id: String,
        /// The agent's name.
        agent: String,
        /// The model's id, when the model has one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    /// `step.started`: a step, numbered from 1, began.
    #[serde(rename = "step.started")]
    StepStarted {
        /// The step's number.
        step: u64,
    },
    /// `text.delta`: a piece of the reply's text.
    #[serde(rename = "text.delta")]
    TextDelta {
        /// The id of the message the text belongs to.
        message_id: String,
        /// The text.
        delta: String,
    },
    /// `object.delta`: the structured answer parsed so far.
    #[serde(rename = "object.delta")]
    ObjectDelta {
        /// The id of the message the answer belongs to.
        message_id: String,
        /// The partial value.
        #[serde(deserialize_with = "required")]
        partial: Value,
    },
    /// `tool.call`: the model called a tool.
    #[serde(rename = "tool.call")]
    ToolCall {
        /// The tool call.
        call: ToolCall,
    },
    /// `tool.result`: a tool call settled.
    #[serde(rename = "tool.result")]
    ToolResult {
        /// The result.
        result: ToolResult,
    },
    /// `decision`: a hook decided something other than to proceed.
    #[serde(rename = "decision")]
    Decision {
        /// The hook.
        hook: HookName,
        /// Its decision.
        decision: Decision,
    },
    /// `interrupt`: the run paused for an answer, with the state it resumes from.
    #[serde(rename = "interrupt")]
    Interrupt {
        /// The request.
        request: ApprovalRequest,
        /// The state to resume from.
        state: Box<SerializedRunState>,
    },
    /// `usage`: the tokens of one model call.
    #[serde(rename = "usage")]
    Usage {
        /// The tokens.
        usage: Usage,
    },
    /// `run.finished`: the run ended; `output` is `None` when absent, `Some(Value::Null)` for
    /// JSON `null`.
    #[serde(rename = "run.finished")]
    RunFinished {
        /// Why the run finished.
        stop_reason: StopReason,
        /// The run's output, if any.
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        output: Option<Value>,
    },
    /// `run.error`: the run failed.
    #[serde(rename = "run.error")]
    RunError {
        /// The error.
        error: SerializableError,
    },
}
