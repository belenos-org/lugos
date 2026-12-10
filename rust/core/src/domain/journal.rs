// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The journal of a durable run's tool calls, tool outcomes, save points and how a run ended.

use super::decision::Elicitation;
use super::errors::SerializableError;
use super::events::StopReason;
use super::json::{present, required};
use super::messages::UserPart;
use super::run_state::{CheckpointPoint, SerializedRunState};
use super::tool_call::{Effect, ToolErrorCode};
use super::usage::PartialUsage;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How a journaled tool call settled, with the usage the tool reported, if any.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
#[non_exhaustive]
pub enum SettledOutcome {
    /// The tool returned a value.
    Returned {
        /// The value.
        #[serde(deserialize_with = "required")]
        value: Value,
        /// The usage the tool reported.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<PartialUsage>,
    },
    /// The tool returned tool content, its parts checked.
    Attached {
        /// The JSON value.
        #[serde(deserialize_with = "required")]
        value: Value,
        /// The parts.
        content: Vec<UserPart>,
        /// The usage the tool reported.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<PartialUsage>,
    },
    /// The tool returned a coded error.
    Coded {
        /// The code.
        code: ToolErrorCode,
        /// The message.
        message: String,
        /// The usage the tool reported.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<PartialUsage>,
    },
    /// The tool failed.
    Threw {
        /// The error.
        error: SerializableError,
        /// The usage the tool reported.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<PartialUsage>,
    },
}

/// A journal entry of a `write` or `external` tool call, by idempotency key.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JournalEntry {
    /// The idempotency key, `runId:step:index`.
    pub key: String,
    /// The approval that allowed this attempt: the id of an approved unknown-outcome request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempt: Option<String>,
    /// How the call settled; `None` while its outcome is unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<SettledOutcome>,
}

/// How a run ended: its stop reason, with its output for `end`, or its error.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum RunEnd {
    /// It finished; `output` is `Some(Value::Null)` for JSON `null` and `None` when absent.
    Stopped {
        /// Why it finished.
        stop_reason: StopReason,
        /// Its output.
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        output: Option<Value>,
    },
    /// It failed.
    Failed {
        /// The error.
        error: SerializableError,
    },
}

impl SettledOutcome {
    /// The usage the tool reported.
    #[must_use]
    pub fn usage(&self) -> Option<&PartialUsage> {
        match self {
            Self::Returned { usage, .. }
            | Self::Attached { usage, .. }
            | Self::Coded { usage, .. }
            | Self::Threw { usage, .. } => usage.as_ref(),
        }
    }
}

/// How the shell's run of one tool call ended: validation, then execution, with the sum of the
/// usage the tool reported, if any.
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub enum ToolOutcome {
    /// The tool returned a value or a coded error, or failed: the outcomes a journal records.
    Settled(SettledOutcome),
    /// The input failed validation.
    Invalid {
        /// The validator's issues.
        issues: Vec<String>,
        /// The usage the tool reported.
        usage: Option<PartialUsage>,
    },
    /// The call needs an approval, or asks the user.
    Approval {
        /// The request's id.
        request_id: String,
        /// The tool's effect.
        effect: Effect,
        /// The question, when the tool asks the user.
        elicitation: Option<Elicitation>,
        /// The ask's opaque state; `Some(Value::Null)` is a value.
        carry: Option<Value>,
        /// The usage the tool reported.
        usage: Option<PartialUsage>,
    },
    /// The call may have run: its begin was saved and no outcome was.
    Unknown {
        /// The request's id, for a human to decide.
        request_id: String,
        /// The tool's effect.
        effect: Effect,
        /// Whether running it again with the same key has no further effect.
        idempotent: bool,
        /// The usage the tool reported.
        usage: Option<PartialUsage>,
    },
}

impl ToolOutcome {
    /// The usage the tool reported.
    #[must_use]
    pub fn usage(&self) -> Option<&PartialUsage> {
        match self {
            Self::Settled(settled) => settled.usage(),
            Self::Invalid { usage, .. }
            | Self::Approval { usage, .. }
            | Self::Unknown { usage, .. } => usage.as_ref(),
        }
    }
}

/// What a save point writes (ADR 0008, section 2).
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub enum Save {
    /// A checkpoint: a new run's first state, before a model call, or a kept reply.
    Checkpoint {
        /// Where.
        point: CheckpointPoint,
        /// The state, marked with its point.
        state: SerializedRunState,
    },
    /// The state of an interrupted run.
    Interrupt {
        /// The state.
        state: SerializedRunState,
    },
    /// The begin of a `write` or `external` tool call, before it executes.
    Begin {
        /// The entry, with no outcome.
        entry: JournalEntry,
    },
    /// The outcome of a journaled tool call.
    Settle {
        /// The entry, with its outcome.
        entry: JournalEntry,
    },
    /// The end of the run.
    End {
        /// The last state.
        state: SerializedRunState,
        /// How it ended.
        end: RunEnd,
    },
}
