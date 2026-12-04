// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The outcome of a run, folded from its events.

use super::events::{AgentEvent, StopReason};
use super::usage::Usage;
use serde::Serialize;
use serde_json::Value;

/// The outcome of a run: its output, if any, its summed usage and why it stopped.
#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct RunResult {
    /// The output of `run.finished`, if it had one (`Some(Value::Null)` for JSON `null`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<Value>,
    /// The usage of every model call, summed.
    pub usage: Usage,
    /// Why the run stopped, once it has.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<StopReason>,
}

impl RunResult {
    /// Folds a run's events into its result, so that the result never disagrees with the stream.
    pub fn from_events<'a>(events: impl IntoIterator<Item = &'a AgentEvent>) -> Self {
        let mut result = Self::default();
        for event in events {
            match event {
                AgentEvent::Usage { usage } => result.usage = result.usage.add(usage),
                AgentEvent::RunFinished {
                    stop_reason,
                    output,
                } => {
                    result.stop_reason = Some(*stop_reason);
                    if output.is_some() {
                        result.output.clone_from(output);
                    }
                }
                _ => {}
            }
        }
        result
    }
}
