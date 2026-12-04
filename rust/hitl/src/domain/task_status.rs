// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The run status derived from a run record and the time, and its MCP Tasks and A2A task states
//! (ADR 0008, section 7). Pure: no clock, no store.

use lugos_core::{RunEnd, RunRecord, RunStatus as RecordStatus, SerializableError};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// Reads a present field, so that JSON `null` is `Some(Value::Null)`; an absent one is `None`.
pub(crate) fn present<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

/// The stop reason of a finished run: an interrupted run is not finished.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FinishedStopReason {
    /// The model answered without asking for a tool.
    End,
    /// The run reached its step limit.
    MaxSteps,
    /// The run reached a budget limit.
    Budget,
    /// A hook denied the run.
    Denied,
    /// The caller aborted the run.
    Aborted,
}

/// A run's status, derived from its record and the time by [`run_status`]. JSON-safe.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum RunStatus {
    /// A process holds a live lease on it.
    Running,
    /// It runs with no live lease: its process may have died.
    Stranded,
    /// It waits for an answer.
    Interrupted,
    /// It finished.
    Finished {
        /// Why.
        stop_reason: FinishedStopReason,
        /// Its output; `Some(Value::Null)` for JSON `null`, `None` when absent.
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        output: Option<Value>,
    },
    /// It failed.
    Failed {
        /// The error.
        error: SerializableError,
    },
}

/// MCP Tasks' `TaskStatus` (extension `io.modelcontextprotocol/tasks`, 2026-07-28).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpTaskStatus {
    /// `working`.
    Working,
    /// `input_required`.
    InputRequired,
    /// `completed`.
    Completed,
    /// `cancelled`.
    Cancelled,
    /// `failed`.
    Failed,
}

/// A2A 1.0.1's `TaskState`, in its JSON form (the enum name).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum A2aTaskState {
    /// `TASK_STATE_UNSPECIFIED`.
    TaskStateUnspecified,
    /// `TASK_STATE_SUBMITTED`.
    TaskStateSubmitted,
    /// `TASK_STATE_WORKING`.
    TaskStateWorking,
    /// `TASK_STATE_COMPLETED`.
    TaskStateCompleted,
    /// `TASK_STATE_FAILED`.
    TaskStateFailed,
    /// `TASK_STATE_CANCELED`.
    TaskStateCanceled,
    /// `TASK_STATE_INPUT_REQUIRED`.
    TaskStateInputRequired,
    /// `TASK_STATE_REJECTED`.
    TaskStateRejected,
    /// `TASK_STATE_AUTH_REQUIRED`.
    TaskStateAuthRequired,
}

/// The status of a run as its record reads at `now`: `Running` while its lease is live,
/// `Stranded` once the lease is absent or `expires_at <= now`, `Interrupted`, `Finished` with the
/// stop reason and output of its `RunEnd`, or `Failed` with its error.
#[must_use]
pub fn run_status(record: &RunRecord, now: u64) -> RunStatus {
    match (record.status, &record.end) {
        (RecordStatus::Running, _) => {
            let live = record.lease.as_ref().is_some_and(|lease| now < lease.expires_at);
            if live { RunStatus::Running } else { RunStatus::Stranded }
        }
        (RecordStatus::Interrupted, _) => RunStatus::Interrupted,
        // An `ended` record always holds its `RunEnd`; a store that lost it reads as failed.
        (_, None) => RunStatus::Failed {
            error: SerializableError {
                name: "Error".to_owned(),
                message: "The run record ended without its end.".to_owned(),
                code: None,
            },
        },
        (_, Some(RunEnd::Failed { error })) => RunStatus::Failed { error: error.clone() },
        (_, Some(RunEnd::Stopped { stop_reason, output })) => {
            // The same names on the wire; `interrupted`, the one a finished run lacks, fails.
            let finished = serde_json::to_value(stop_reason).and_then(serde_json::from_value);
            match finished {
                Ok(stop_reason) => RunStatus::Finished { stop_reason, output: output.clone() },
                Err(_) => RunStatus::Interrupted,
            }
        }
    }
}

/// ADR 0008, section 7: each run status's MCP `TaskStatus` and A2A `TaskState`.
fn task_states(status: &RunStatus) -> (McpTaskStatus, A2aTaskState) {
    use FinishedStopReason as Stop;
    match status {
        RunStatus::Running | RunStatus::Stranded => {
            (McpTaskStatus::Working, A2aTaskState::TaskStateWorking)
        }
        RunStatus::Interrupted => {
            (McpTaskStatus::InputRequired, A2aTaskState::TaskStateInputRequired)
        }
        RunStatus::Finished { stop_reason: Stop::End, .. } => {
            (McpTaskStatus::Completed, A2aTaskState::TaskStateCompleted)
        }
        RunStatus::Finished { stop_reason: Stop::MaxSteps | Stop::Budget, .. }
        | RunStatus::Failed { .. } => (McpTaskStatus::Completed, A2aTaskState::TaskStateFailed),
        RunStatus::Finished { stop_reason: Stop::Denied, .. } => {
            (McpTaskStatus::Completed, A2aTaskState::TaskStateRejected)
        }
        RunStatus::Finished { stop_reason: Stop::Aborted, .. } => {
            (McpTaskStatus::Cancelled, A2aTaskState::TaskStateCanceled)
        }
    }
}

/// The MCP `TaskStatus` of a run status. An ended run is `Completed`, its result carrying any
/// error, except an aborted one, `Cancelled`; MCP's `failed` is for JSON-RPC errors and is never
/// produced.
#[must_use]
pub fn mcp_task_status(status: &RunStatus) -> McpTaskStatus {
    task_states(status).0
}

/// The A2A `TaskState` of a run status. `TaskStateUnspecified`, `TaskStateSubmitted` and
/// `TaskStateAuthRequired` are never produced.
#[must_use]
pub fn a2a_task_state(status: &RunStatus) -> A2aTaskState {
    task_states(status).1
}
