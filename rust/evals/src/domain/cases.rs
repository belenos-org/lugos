// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Cases from finished runs (ADR 0014, section 3). The input is the caller's or read from the
//! run's own place, never guessed; the system message, which holds trusted instructions, is never
//! copied.

use super::score::{EvalCase, Expected, TrajectoryEntry};
use super::trajectory::{trajectory_entry, trajectory_of};
use lugos_core::{
    AgentEvent, AssistantPart, LugosError, Message, RunEnd, RunInput, RunRecord, RunStatus,
    SerializableError, StopReason, UserPart,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A case recorded from a run: its id, its input, and the output and trajectory it expects.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RunCase {
    /// The case's id.
    pub id: String,
    /// The run's input: a text-only input is its text; one with media keeps its parts, URLs
    /// included.
    pub input: RunInput,
    /// The run's output and the tool calls the model asked for.
    pub expected: Expected,
}

impl From<RunCase> for EvalCase {
    /// The case as a golden set holds it, its input in [`EvalCase::fields`].
    fn from(case: RunCase) -> Self {
        let mut eval = EvalCase::new(case.id);
        eval.expected = Some(case.expected);
        eval.fields
            .insert("input".to_owned(), serde_json::to_value(case.input).unwrap_or_default());
        eval
    }
}

/// A finished run: its events with the caller's id and input, or a durable run record, whose id
/// defaults to its run id.
#[derive(Debug, Clone, Copy)]
pub enum RunSource<'a> {
    /// A run's events.
    Events {
        /// The case's id.
        id: &'a str,
        /// The run's input.
        input: &'a RunInput,
        /// The run's events.
        events: &'a [AgentEvent],
    },
    /// A durable run record.
    Record {
        /// The record.
        record: &'a RunRecord,
        /// The case's id, when not the run's.
        id: Option<&'a str>,
    },
}

fn refuse(why: &str) -> LugosError {
    LugosError::config(format!("caseFromRun records only runs ended with end: {why}"))
}

/// A value's JSON text without its quotes: the name of a stop reason or a status.
fn name_of(value: &impl Serialize) -> String {
    match serde_json::to_value(value) {
        Ok(Value::String(name)) => name,
        _ => String::new(),
    }
}

fn error_name(error: &SerializableError) -> &str {
    error.code.as_deref().unwrap_or(&error.name)
}

fn expected_of(output: Option<&Value>, trajectory: Vec<TrajectoryEntry>) -> Expected {
    Expected { output: output.cloned(), trajectory: Some(trajectory), ..Expected::default() }
}

/// A case's input: a text-only input as its text, as before M20, otherwise its parts.
fn case_input(parts: Vec<UserPart>) -> RunInput {
    let texts: Option<String> = parts
        .iter()
        .map(|part| match part {
            UserPart::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    texts.map_or(RunInput::Parts(parts), RunInput::Text)
}

fn from_events(id: &str, input: &RunInput, events: &[AgentEvent]) -> Result<RunCase, LugosError> {
    let input = case_input(input.parts());
    if input == RunInput::Text(String::new()) {
        return Err(LugosError::config("caseFromRun needs a non-empty input"));
    }
    let last = events.iter().rev().find(|event| {
        matches!(event, AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. })
    });
    let output = match last {
        None => return Err(refuse("no run.finished")),
        Some(AgentEvent::RunError { error }) => {
            return Err(refuse(&format!("run.error {}", error_name(error))));
        }
        Some(AgentEvent::RunFinished { stop_reason, output }) => {
            if *stop_reason != StopReason::End {
                return Err(refuse(&format!("stop reason {}", name_of(stop_reason))));
            }
            output.as_ref()
        }
        Some(_) => None,
    };
    let expected = expected_of(output, trajectory_of(events));
    Ok(RunCase { id: id.to_owned(), input, expected })
}

fn from_record(record: &RunRecord, id: Option<&str>) -> Result<RunCase, LugosError> {
    let output = match (&record.status, &record.end) {
        (RunStatus::Ended, Some(RunEnd::Stopped { stop_reason, output })) => {
            if *stop_reason != StopReason::End {
                return Err(refuse(&format!("stop reason {}", name_of(stop_reason))));
            }
            output.as_ref()
        }
        (RunStatus::Ended, Some(RunEnd::Failed { error })) => {
            return Err(refuse(&format!("end.error {}", error_name(error))));
        }
        (status, _) => return Err(refuse(&format!("status {}", name_of(status)))),
    };
    let state = &record.state;
    // Without a conversation the run's input is its first user message, after any system message.
    // With one, stored exchanges come first, so only the state's own input is the run's.
    let parts = match &state.conversation {
        Some(conversation) => conversation.input.parts(),
        None => state
            .messages
            .iter()
            .find_map(|message| match message {
                Message::User { content } => Some(content.clone()),
                _ => None,
            })
            .unwrap_or_default(),
    };
    let input = case_input(parts);
    // Stored exchanges hold text only, so every tool-call part belongs to this run.
    let trajectory = state
        .messages
        .iter()
        .flat_map(|message| match message {
            Message::Assistant { content } => content
                .iter()
                .filter_map(|part| match part {
                    AssistantPart::ToolCall(call) => Some(trajectory_entry(call)),
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        })
        .collect();
    if input == RunInput::Text(String::new()) {
        return Err(LugosError::config("caseFromRun found no user input in the record"));
    }
    let id = id.unwrap_or(&record.run_id).to_owned();
    Ok(RunCase { id, input, expected: expected_of(output, trajectory) })
}

/// Builds a case from a run that ended with stop reason `end`: its input, its output as
/// `expected.output` and the tool calls the model asked for as `expected.trajectory`.
///
/// # Errors
///
/// `config_invalid` naming why for any other end, a missing end, a record not yet ended, or an
/// empty input.
pub fn case_from_run(source: RunSource<'_>) -> Result<RunCase, LugosError> {
    match source {
        RunSource::Events { id, input, events } => from_events(id, input, events),
        RunSource::Record { record, id } => from_record(record, id),
    }
}
