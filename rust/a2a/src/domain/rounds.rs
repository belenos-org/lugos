// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Where a tool call starts (ADR 0011, sections 8 to 10): round 0 with the model's message, or,
//! on an approved resume, the next round of the same task with the person's reply. The carry and
//! the answer come from a stored state the desk may not have written, so both are checked.

use super::reply::failed;
use lugos_core::{ToolError, ToolErrorCode, ToolOutput};
use serde_json::Value;

/// The message a tool call sends: its round, its text, and the task it continues, if any.
pub(crate) struct Send {
    pub(crate) round: u64,
    pub(crate) text: String,
    pub(crate) task: Option<(String, String)>,
}

fn invalid(message: &str) -> ToolOutput {
    ToolError::new(ToolErrorCode::InputInvalid, message).into()
}

/// The message to send, or why none is sent.
pub(crate) fn start_of(
    input: &Value,
    carry: Option<&Value>,
    answer: Option<&Value>,
) -> Result<Send, ToolOutput> {
    let Some(message) = input.get("message").and_then(Value::as_str) else {
        return Err(invalid("the input must be an object with a string message"));
    };
    let Some(carry) = carry else {
        return Ok(Send { round: 0, text: message.to_owned(), task: None });
    };
    let string = |key: &str| carry.get(key).and_then(Value::as_str).map(str::to_owned);
    // A round lugos wrote is a whole count that fits `u64`: a larger one is refused, not
    // saturated (D-56).
    let float = carry.get("round").and_then(Value::as_f64).filter(|round| round.fract() == 0.0);
    let float = float.filter(|round| *round < 1.8446744073709552e19).map(|round| round as u64);
    let round = carry.get("round").and_then(Value::as_u64).or(float);
    let (Some(task_id), Some(context_id), Some(round)) =
        (string("taskId"), string("contextId"), round.filter(|round| *round >= 1))
    else {
        return Err(failed("the A2A call’s carry is not one lugos wrote".to_owned()));
    };
    let reply = answer.and_then(Value::as_object).filter(|answer| answer.len() == 1);
    let Some(text) = reply.and_then(|reply| reply.get("reply")).and_then(Value::as_str) else {
        return Err(invalid("the answer must be an object holding only a string reply"));
    };
    Ok(Send { round, text: text.to_owned(), task: Some((task_id, context_id)) })
}
