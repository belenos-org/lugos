// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The rounds of an input-required tool call (ADR 0010, section 4). Each server question becomes a
//! returned ask, and its answers, gathered in the ask's carry, go back with the retry. The carry is
//! JSON in the run state: `{requestState?, pending: [{key, message, requestedSchema}, …],
//! collected: {…}, round}`; the first `pending` question is the one being asked, and `round`
//! counts the server's input-required results.

use super::tools::failed;
use lugos_core::{Elicitation, ToolElicitation, ToolError, ToolErrorCode, ToolOutput};
use lugos_hitl::{check_elicitation, parse_elicitation};
use serde_json::{Map, Value, json};

/// The next `tools/call` to send, or the call's end: an ask, or an error for the model.
pub(crate) enum Step {
    /// A `tools/call` of round `round`, with the answers and state it carries, if any.
    Send { round: u64, input_responses: Option<Value>, request_state: Option<String> },
    /// The call's end.
    Done(ToolOutput),
}

type Object = Map<String, Value>;

fn question_of(value: &Value) -> Option<Value> {
    let key = value.get("key")?.as_str()?;
    let message = value.get("message")?.as_str()?;
    let schema = value.get("requestedSchema")?.as_object()?;
    Some(json!({ "key": key, "message": message, "requestedSchema": schema }))
}

fn ask(question: &Value, carry: Object) -> Step {
    let message = question["message"].as_str().unwrap_or_default().to_owned();
    let schema = question["requestedSchema"].as_object().cloned().unwrap_or_default();
    let elicitation = Elicitation { message, requested_schema: schema };
    Step::Done(ToolOutput::Elicitation(
        ToolElicitation::new(elicitation).with_carry(Value::Object(carry)),
    ))
}

/// A JSON number that is a whole count from 0 to `u64::MAX`, such as `3` or `3.0`; any other
/// round is a tampered carry (D-56).
fn whole(round: &Value) -> Option<u64> {
    let float = round
        .as_f64()
        .filter(|float| float.fract() == 0.0 && (0.0..1.8446744073709552e19).contains(float));
    round.as_u64().or(float.map(|float| float as u64))
}

fn carry_of(value: &Value) -> Option<Object> {
    let pending = value.get("pending")?.as_array()?;
    let kept: Option<Vec<Value>> = pending.iter().map(question_of).collect();
    let kept = kept.filter(|kept| !kept.is_empty())?;
    let collected = value.get("collected")?.as_object()?;
    // A round lugos wrote is a whole count that fits `u64`; any other number was not written by it.
    let round = value.get("round").and_then(whole)?;
    let mut carry = Object::new();
    carry.insert("pending".to_owned(), Value::Array(kept));
    carry.insert("collected".to_owned(), Value::Object(collected.clone()));
    carry.insert("round".to_owned(), json!(round));
    if let Some(state) = value.get("requestState") {
        carry.insert("requestState".to_owned(), Value::String(state.as_str()?.to_owned()));
    }
    Some(carry)
}

fn state_of(holder: &Object) -> Option<String> {
    holder.get("requestState").and_then(Value::as_str).map(str::to_owned)
}

/// Where a call starts: a first `tools/call`, or, when it runs again with the user's `answer`,
/// the next question of the same result, or the retry with every answer, checked again first.
pub(crate) fn start_of(carried: Option<&Value>, answer: Option<&Value>) -> Step {
    let Some(carried) = carried else {
        return Step::Send { round: 0, input_responses: None, request_state: None };
    };
    let Some(mut carry) = carry_of(carried) else {
        return Step::Done(failed("the MCP call’s carry is not one lugos wrote"));
    };
    let pending = carry["pending"].as_array().cloned().unwrap_or_default();
    let asked = &pending[0];
    let content = answer.cloned().unwrap_or_default();
    let schema = asked["requestedSchema"].as_object().cloned().unwrap_or_default();
    let issues = check_elicitation(&schema, &content);
    if !content.is_object() || !issues.is_empty() {
        let message = format!("the answer does not fit the form: {}", issues.join("; "));
        return Step::Done(ToolOutput::Error(ToolError::new(ToolErrorCode::InputInvalid, message)));
    }
    let mut gathered = carry["collected"].as_object().cloned().unwrap_or_default();
    gathered.insert(asked["key"].as_str().unwrap_or_default().to_owned(), content);
    if pending.len() > 1 {
        carry.insert("pending".to_owned(), Value::Array(pending[1..].to_vec()));
        carry.insert("collected".to_owned(), Value::Object(gathered));
        return ask(&pending[1], carry);
    }
    let responses: Object = gathered
        .into_iter()
        .map(|(key, content)| (key, json!({ "action": "accept", "content": content })))
        .collect();
    Step::Send {
        round: carry["round"].as_u64().unwrap_or_default(),
        input_responses: Some(Value::Object(responses)),
        request_state: state_of(&carry),
    }
}

/// A server request as a form question, or why lugos does not answer it.
fn question_from(key: &str, request: &Value) -> Result<Value, String> {
    let method = request.get("method");
    let params = request.get("params").and_then(Value::as_object);
    let (Some("elicitation/create"), Some(params)) = (method.and_then(Value::as_str), params)
    else {
        let named = method.and_then(Value::as_str).unwrap_or("undefined");
        return Err(format!(
            "the MCP server asked for {named} ({key}), which lugos does not answer"
        ));
    };
    let form: Object = ["mode", "message", "requestedSchema"]
        .iter()
        .filter_map(|field| Some(((*field).to_owned(), params.get(*field)?.clone())))
        .collect();
    let parsed = parse_elicitation(&Value::Object(form))
        .map_err(|issues| format!("the MCP server's form is invalid: {}", issues.join("; ")))?;
    Ok(json!({ "key": key, "message": parsed.message, "requestedSchema": parsed.requested_schema }))
}

/// What follows the server's input-required result in round `round`: an immediate retry when it
/// asks nothing, else an ask for its first question in key order; past `max_rounds`, an error.
pub(crate) fn next_of(result: &Object, round: u64, max_rounds: u32) -> Step {
    if round >= u64::from(max_rounds) {
        return Step::Done(failed(format!(
            "the MCP server asked for input more than {max_rounds} times"
        )));
    }
    let asked = result.get("inputRequests").and_then(Value::as_object).cloned().unwrap_or_default();
    // The reference's `Object.keys(…).sort()`: UTF-16 code-unit order, whatever order the map
    // keeps (a `preserve_order` feature elsewhere in the graph keeps insertion order).
    let mut keys: Vec<&String> = asked.keys().collect();
    keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let mut questions = Vec::new();
    for key in keys {
        match question_from(key, &asked[key]) {
            Ok(question) => questions.push(question),
            Err(why) => return Step::Done(failed(why)),
        }
    }
    let state = state_of(result);
    let Some(first) = questions.first().cloned() else {
        return Step::Send { round: round + 1, input_responses: None, request_state: state };
    };
    let mut carry = Object::new();
    carry.insert("pending".to_owned(), Value::Array(questions));
    carry.insert("collected".to_owned(), json!({}));
    carry.insert("round".to_owned(), json!(round + 1));
    if let Some(state) = state {
        carry.insert("requestState".to_owned(), Value::String(state));
    }
    ask(&first, carry)
}
