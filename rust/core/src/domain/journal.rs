// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The journal of a durable run's tool calls, and how a run ended.

use super::errors::SerializableError;
use super::events::StopReason;
use super::json::{present, required};
use super::tool_call::ToolErrorCode;
use super::usage::PartialUsage;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How a journaled tool call settled, with the usage the tool reported, if any.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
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
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        output: Option<Value>,
    },
    /// It failed.
    Failed {
        /// The error.
        error: SerializableError,
    },
}
