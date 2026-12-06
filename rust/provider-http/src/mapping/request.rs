// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A model request as a chat-completions request body. The mappings read the request in its
//! JSON form, the reference's, so that each wire format is written as the reference writes it.

use lugos_core::json_text;
use serde_json::{Map, Value, json};

/// A JSON object: a request body, or fields added to one.
pub type JsonObject = Map<String, Value>;

/// The chat request field that carries `max_output_tokens`; endpoints differ on which one they
/// honour.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[non_exhaustive]
pub enum MaxTokensField {
    /// `max_tokens`.
    #[default]
    MaxTokens,
    /// `max_completion_tokens`.
    MaxCompletionTokens,
}

/// The fields a chat model call sets or depends on: the caller's `body` may not set them.
pub(crate) const CHAT_RESERVED: &[&str] = &[
    "model",
    "messages",
    "stream",
    "stream_options",
    "n",
    "tools",
    "tool_choice",
    "response_format",
    "max_tokens",
    "max_completion_tokens",
    "temperature",
    "seed",
];

/// The parts of `message`'s content whose `type` is `kind`.
pub(crate) fn parts<'a>(message: &'a Value, kind: &'a str) -> impl Iterator<Item = &'a Value> {
    let content = message["content"].as_array().map_or(&[][..], Vec::as_slice);
    content.iter().filter(move |part| part["type"] == kind)
}

/// The text of a value that is a string.
pub(crate) fn text_of(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

/// A tool result's output as sent: a string as is, any other value as its JSON text.
pub(crate) fn output_text(output: &Value) -> Value {
    json!(output.as_str().map_or_else(|| json_text(output), str::to_owned))
}

/// The object a `json!` literal gives; empty for any other value.
pub(crate) fn object(value: Value) -> JsonObject {
    match value {
        Value::Object(object) => object,
        _ => JsonObject::new(),
    }
}

/// The messages of a request's JSON form.
pub(crate) fn messages(request: &Value) -> &[Value] {
    request["messages"].as_array().map_or(&[], Vec::as_slice)
}

/// The request's tools, each mapped by `tool`, and its tool choice mapped by `choice`, when it
/// offers tools.
pub(crate) fn add_tools(
    body: &mut JsonObject,
    request: &Value,
    tool: impl Fn(&Value) -> Value,
    choice: impl Fn(&Value) -> Value,
) {
    let tools = request["tools"].as_array().map_or(&[][..], Vec::as_slice);
    if !tools.is_empty() {
        body.insert("tools".to_owned(), tools.iter().map(tool).collect());
        body.insert("tool_choice".to_owned(), choice(&request["toolChoice"]));
    }
}

/// Copies the request's field `from`, when set, as the body's `to`; a whole number as an integer,
/// as ECMAScript writes it (`0`, not `0.0`).
pub(crate) fn copy(body: &mut JsonObject, request: &Value, from: &str, to: &str) {
    if let Some(value) = request.get(from) {
        let whole = value.as_f64().filter(|number| number.fract() == 0.0 && number.abs() < 9e15);
        body.insert(
            to.to_owned(),
            whole.map_or_else(|| value.clone(), |number| json!(number as i64)),
        );
    }
}

fn messages_of(message: &Value) -> Vec<Value> {
    match text_of(&message["role"]) {
        "system" => vec![json!({ "role": "system", "content": message["content"] })],
        "user" => {
            let texts: Vec<&Value> = parts(message, "text").collect();
            let content = match texts[..] {
                [only] => only["text"].clone(),
                _ => texts
                    .iter()
                    .map(|part| json!({ "type": "text", "text": part["text"] }))
                    .collect(),
            };
            vec![json!({ "role": "user", "content": content })]
        }
        "assistant" => {
            let text: String = parts(message, "text").map(|part| text_of(&part["text"])).collect();
            let calls: Vec<Value> = parts(message, "tool-call")
                .map(|part| {
                    let function = json!({ "name": part["name"], "arguments": part["input"] });
                    json!({ "id": part["callId"], "type": "function", "function": function })
                })
                .collect();
            let content =
                if text.is_empty() && !calls.is_empty() { Value::Null } else { json!(text) };
            if calls.is_empty() {
                vec![json!({ "role": "assistant", "content": content })]
            } else {
                vec![json!({ "role": "assistant", "content": content, "tool_calls": calls })]
            }
        }
        _ => parts(message, "tool-result")
            .map(|result| {
                let content = output_text(&result["output"]);
                json!({ "role": "tool", "tool_call_id": result["callId"], "content": content })
            })
            .collect(),
    }
}

fn tool_choice_of(choice: &Value) -> Value {
    match choice.get("name") {
        Some(name) => json!({ "type": "function", "function": { "name": name } }),
        None => choice.clone(),
    }
}

/// The streamed chat-completions body for `model_id`. Options left unset are omitted.
pub(crate) fn chat_body(model_id: &str, request: &Value, field: MaxTokensField) -> JsonObject {
    let messages: Vec<Value> = messages(request).iter().flat_map(messages_of).collect();
    let mut body = object(json!({ "model": model_id, "messages": messages }));
    add_tools(
        &mut body,
        request,
        |tool| {
            let function = json!({
                "name": tool["name"],
                "description": tool["description"],
                "parameters": tool["inputSchema"],
            });
            json!({ "type": "function", "function": function })
        },
        tool_choice_of,
    );
    if request["responseFormat"]["type"] == "json" {
        let schema = json!({ "name": "output", "schema": request["responseFormat"]["schema"] });
        body.insert(
            "response_format".to_owned(),
            json!({ "type": "json_schema", "json_schema": schema }),
        );
    }
    let field = match field {
        MaxTokensField::MaxTokens => "max_tokens",
        MaxTokensField::MaxCompletionTokens => "max_completion_tokens",
    };
    copy(&mut body, request, "maxOutputTokens", field);
    copy(&mut body, request, "temperature", "temperature");
    copy(&mut body, request, "seed", "seed");
    body.insert("stream".to_owned(), json!(true));
    body.insert("stream_options".to_owned(), json!({ "include_usage": true }));
    body
}
