// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The todo list (ADR 0016, section 10): its JSON Schema and its validation. The list is the whole
//! plan at each call; a content is non-empty, a status one of three.

use lugos_core::JsonSchema;
use serde_json::{Value, json};

const STATUSES: [&str; 3] = ["pending", "in_progress", "completed"];

/// The object a JSON value holds, as a schema; empty for any other value.
pub fn object(value: Value) -> JsonSchema {
    match value {
        Value::Object(map) => map,
        _ => JsonSchema::new(),
    }
}

/// The input the model sees: the whole list.
pub fn todos_schema() -> JsonSchema {
    let item = json!({
        "type": "object",
        "properties": {
            "content": { "type": "string", "minLength": 1 },
            "status": { "type": "string", "enum": STATUSES },
        },
        "required": ["content", "status"],
        "additionalProperties": false,
    });
    object(json!({
        "type": "object",
        "properties": { "todos": { "type": "array", "items": item } },
        "required": ["todos"],
        "additionalProperties": false,
    }))
}

/// The validated list, each item reduced to its content and status, or why the input is not one.
/// A content is blank when it holds only what ECMAScript's `trim` removes.
pub fn read_todos(input: &Value) -> Result<Value, String> {
    let Some(items) = input.get("todos").and_then(Value::as_array) else {
        return Err("the input must be an object with a todos array".to_owned());
    };
    let mut todos = Vec::new();
    for (at, item) in items.iter().enumerate() {
        let blank = |text: &&str| {
            text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}').is_empty()
        };
        let Some(content) = item.get("content").and_then(Value::as_str).filter(|c| !blank(c))
        else {
            return Err(format!("todos[{at}] needs a non-empty content"));
        };
        let status = item.get("status");
        let Some(known) = status.and_then(Value::as_str).filter(|s| STATUSES.contains(s)) else {
            let shown = status.map_or_else(|| "undefined".to_owned(), Value::to_string);
            let expected = "must be pending, in_progress or completed";
            return Err(format!("todos[{at}].status {expected}, not {shown}"));
        };
        todos.push(json!({ "content": content, "status": known }));
    }
    Ok(Value::Array(todos))
}
