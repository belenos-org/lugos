// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The events of a run: the single source of truth of what it did.

use super::usage::Usage;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Why a run finished. A failure ends with `run.error` instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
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
#[serde(tag = "type")]
#[non_exhaustive]
pub enum AgentEvent {
    /// `run.started`: the run began, with the agent's name and its model's id.
    #[serde(rename = "run.started", rename_all = "camelCase")]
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
    #[serde(rename = "text.delta", rename_all = "camelCase")]
    TextDelta {
        /// The id of the message the text belongs to.
        message_id: String,
        /// The text.
        delta: String,
    },
    /// `usage`: the tokens of one model call.
    #[serde(rename = "usage")]
    Usage {
        /// The tokens.
        usage: Usage,
    },
    /// `run.finished`: the run ended; `output` is `None` when absent, `Some(Value::Null)` for
    /// JSON `null`.
    #[serde(rename = "run.finished", rename_all = "camelCase")]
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
}

/// Reads a field that is present, so that JSON `null` is `Some(Value::Null)`; an absent field is
/// `None` through `#[serde(default)]` (ADR 0018, section 3).
fn present<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}
