// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A child run as a tool outcome (ADR 0016, section 11): a `tool_failed` naming why it stopped,
//! or, when it is interrupted, a returned ask carrying its state; and, on an approved resume, the
//! child's answers read from the parent's.

use super::todos::object;
use lugos_core::{
    ApprovalAnswer, ApprovalRequest, Approvals, Elicitation, RunResult, SerializedRunState,
    ToolElicitation, ToolError, ToolErrorCode, ToolOutput,
};
use serde_json::{Map, Value, json};

/// Where a resumed call starts: the child's segment and its state.
pub struct Carried {
    /// The segment, from 1 on a resume.
    pub round: u64,
    /// The child's state.
    pub state: SerializedRunState,
}

fn failed(message: String) -> ToolOutput {
    ToolOutput::Error(ToolError::new(ToolErrorCode::ToolFailed, message))
}

/// The reference's name of a serialized enum value, such as an effect or a stop reason.
fn named(value: impl serde::Serialize) -> String {
    serde_json::to_value(value).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()
}

/// The carry of a returned ask, read back: lugos wrote it, but it comes from a stored state.
pub fn read_carry(carry: &Value) -> Result<Carried, ToolOutput> {
    let round = carry.get("round").and_then(Value::as_u64).filter(|round| *round >= 1);
    let state = carry.get("state").cloned().map(serde_json::from_value::<SerializedRunState>);
    match (round, state) {
        (Some(round), Some(Ok(state))) if state.version == 1 => Ok(Carried { round, state }),
        _ => Err(failed("the agent tool’s carry is not one lugos wrote".to_owned())),
    }
}

/// The child's answers: the ask's content for one elicitation, else one boolean per request.
pub fn answers_of(state: &SerializedRunState, answer: Option<&Value>) -> Approvals {
    if let Some(only) = state.approvals.first().filter(|only| only.elicitation.is_some()) {
        let approved = ApprovalAnswer::Approved { input: None, content: answer.cloned() };
        return Approvals::from([(only.request_id.clone(), approved)]);
    }
    let field = |id: &str| answer.and_then(|fields| fields.get(id)) == Some(&Value::Bool(true));
    let answer = |id: &str| match field(id) {
        true => ApprovalAnswer::Approved { input: None, content: None },
        false => ApprovalAnswer::Denied { reason: None, action: None },
    };
    state.approvals.iter().map(|each| (each.request_id.clone(), answer(&each.request_id))).collect()
}

fn describe(request: &ApprovalRequest) -> String {
    let reason = &request.reason;
    match &request.call {
        None => reason.clone(),
        Some(call) => {
            let effect = request.effect.map_or_else(|| "unknown".to_owned(), named);
            format!("{reason} (tool {}, effect {effect})", call.name)
        }
    }
}

/// The ask for an interrupted child, whose state the carry holds, or why it cannot be asked.
fn ask_for(name: &str, state: &SerializedRunState, round: u64) -> ToolOutput {
    let requests = &state.approvals;
    let questions = requests.iter().filter(|request| request.elicitation.is_some()).count();
    let carry = json!({ "round": round + 1, "state": state });
    if let [ApprovalRequest { elicitation: Some(question), .. }] = requests.as_slice() {
        return ToolElicitation::new(question.clone()).with_carry(carry).into();
    }
    if questions > 0 {
        let approvals = requests.len() - questions;
        return failed(format!(
            "the subagent {name} asks {questions} question(s) and {approvals} approval(s) at once: an agent tool forwards one question, or approvals only"
        ));
    }
    let field = |request| json!({ "type": "boolean", "title": "Approve", "description": describe(request) });
    let properties: Map<String, Value> =
        requests.iter().map(|request| (request.request_id.clone(), field(request))).collect();
    let required: Vec<&String> = requests.iter().map(|request| &request.request_id).collect();
    let schema = json!({ "type": "object", "properties": properties, "required": required });
    let message = format!("The subagent {name} asks for approval.");
    let elicitation = Elicitation { message, requested_schema: object(schema) };
    ToolElicitation::new(elicitation).with_carry(carry).into()
}

/// Why a child that did not end cannot give a value: an ask, or a `tool_failed`; else `None`.
pub fn stopped(name: &str, result: &RunResult, round: u64) -> Option<ToolOutput> {
    if let Some(error) = &result.error {
        let code = error.code.as_ref().unwrap_or(&error.name);
        return Some(failed(format!("the subagent {name} failed with {code}: {}", error.message)));
    }
    match (result.stop_reason.map(named).as_deref(), &result.state) {
        (Some("end"), _) => None,
        (Some("interrupted"), Some(state)) => Some(ask_for(name, state, round)),
        (reason, _) => {
            Some(failed(format!("the subagent {name} stopped: {}", reason.unwrap_or("undefined"))))
        }
    }
}
