// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What a `SendMessage` reply gives the model (ADR 0011, sections 8 and 9), read from its JSON: a
//! value, an ask for a task in `INPUT_REQUIRED`, or a `tool_failed` error.

use lugos_core::{Elicitation, ToolElicitation, ToolError, ToolErrorCode, ToolOutput};
use serde_json::{Map, Value, json};

/// A failed tool call, as a value for the model.
pub(crate) fn failed(message: String) -> ToolOutput {
    ToolError::new(ToolErrorCode::ToolFailed, message).into()
}

fn parts_of(holder: Option<&Value>) -> Vec<Value> {
    holder
        .and_then(|holder| holder.get("parts"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn text_of(parts: &[Value]) -> String {
    let texts = parts.iter().filter_map(|part| part.get("text").and_then(Value::as_str));
    texts.collect::<Vec<_>>().join("\n")
}

/// The parts as the model reads them: text joined by lines, data values, files by reference or
/// by their decoded size.
fn value_from(parts: &[Value]) -> Map<String, Value> {
    let (mut data, mut files) = (Vec::new(), Vec::new());
    for part in parts.iter().filter(|part| part.is_object()) {
        if let Some(value) = part.get("data") {
            data.push(value.clone());
        }
        let mut about = Map::new();
        for key in ["filename", "mediaType"] {
            if let Some(text) = part.get(key).filter(|value| value.is_string()) {
                about.insert(key.to_owned(), text.clone());
            }
        }
        if let Some(url) = part.get("url").filter(|url| url.is_string()) {
            about.insert("url".to_owned(), url.clone());
            files.push(Value::Object(about));
        } else if let Some(raw) = part.get("raw").and_then(Value::as_str) {
            let size = raw.chars().filter(|c| *c != '=' && !c.is_whitespace()).count() * 3 / 4;
            about.insert("bytes".to_owned(), json!(size));
            files.push(Value::Object(about));
        }
    }
    let mut value = Map::from_iter([("text".to_owned(), json!(text_of(parts)))]);
    if !data.is_empty() {
        value.insert("data".to_owned(), Value::Array(data));
    }
    if !files.is_empty() {
        value.insert("files".to_owned(), Value::Array(files));
    }
    value
}

/// The value of a direct `Message` reply: its parts.
pub(crate) fn message_value(message: &Value) -> ToolOutput {
    Value::Object(value_from(&parts_of(Some(message)))).into()
}

/// A value, an ask or a failure naming its state, for a `Task` reply to the message of `round`.
pub(crate) fn task_outcome(task: &Value, name: &str, round: u64, max_rounds: u32) -> ToolOutput {
    let string =
        |value: Option<&Value>| value.and_then(Value::as_str).unwrap_or_default().to_owned();
    let (task_id, context_id) = (string(task.get("id")), string(task.get("contextId")));
    let status = task.get("status");
    let state = status.and_then(|status| status.get("state")).and_then(Value::as_str);
    let said = parts_of(status.and_then(|status| status.get("message")));
    match state.unwrap_or("TASK_STATE_UNSPECIFIED") {
        "TASK_STATE_COMPLETED" => {
            let artifacts = task.get("artifacts").and_then(Value::as_array);
            let held: Vec<Value> = artifacts
                .into_iter()
                .flatten()
                .flat_map(|artifact| parts_of(Some(artifact)))
                .collect();
            let mut value = value_from(if held.is_empty() { &said } else { &held });
            value.insert("taskId".to_owned(), json!(task_id));
            value.insert("contextId".to_owned(), json!(context_id));
            Value::Object(value).into()
        }
        "TASK_STATE_INPUT_REQUIRED" if round + 1 > u64::from(max_rounds) => {
            failed(format!("the remote agent {name} asked for input more than {max_rounds} times"))
        }
        "TASK_STATE_INPUT_REQUIRED" => {
            let text = text_of(&said);
            let message = if text.is_empty() {
                format!("The remote agent {name} needs more input.")
            } else {
                text
            };
            let form = json!({
                "type": "object",
                "properties": { "reply": { "type": "string", "title": "Reply" } },
                "required": ["reply"],
            });
            let requested_schema = form.as_object().cloned().unwrap_or_default();
            let carry = json!({ "taskId": task_id, "contextId": context_id, "round": round + 1 });
            ToolElicitation::new(Elicitation { message, requested_schema }).with_carry(carry).into()
        }
        state => {
            let text = text_of(&said);
            let said = if text.is_empty() { String::new() } else { format!(": {text}") };
            failed(format!("the remote task {task_id} is in {state}{said}"))
        }
    }
}
