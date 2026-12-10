// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A model request as a Messages API request body, version 2026-10-21 (ADR 0012, section 3): the
//! system messages joined into `system`, tool results as `tool_result` blocks in a user message,
//! thinking blocks sent back from this format's own provider data. No `temperature`, which this
//! version refuses, and no `seed`, which it has no field for.

use crate::mapping::placement::with_provider_data;
use crate::mapping::request::{
    JsonObject, add_tools, content_of, messages, object, output_text, parts, text_of, with_filename,
};
use serde_json::{Value, json};

/// The API version this mapping speaks, sent as `anthropic-version`.
pub(crate) const MESSAGES_VERSION: &str = "2026-10-21";

/// The fields a Messages model call sets or depends on: the caller's `body` may not set them.
pub(crate) const MESSAGES_RESERVED: &[&str] = &[
    "model",
    "system",
    "messages",
    "tools",
    "tool_choice",
    "output_config.format",
    "max_tokens",
    "stream",
    "temperature",
    "top_p",
    "top_k",
];

/// A tool call's input as an object: its JSON text parsed, or `{}` when that is no object.
fn input_of(text: &str) -> Value {
    match serde_json::from_str(text) {
        Ok(Value::Object(input)) => Value::Object(input),
        _ => json!({}),
    }
}

/// A thinking or redacted thinking block, sent back exactly as it came; other shapes skipped.
fn thinking_of(item: &JsonObject) -> Option<Value> {
    let kind = item.get("type")?;
    (kind == "thinking" || kind == "redacted_thinking").then(|| Value::Object(item.clone()))
}

/// A user or tool content part as a block: an image, or a PDF as a document titled by its name.
fn block(part: &Value) -> Value {
    let source = match part.get("data") {
        Some(data) => json!({ "type": "base64", "media_type": part["mediaType"], "data": data }),
        None => json!({ "type": "url", "url": part["url"] }),
    };
    match text_of(&part["type"]) {
        "text" => json!({ "type": "text", "text": part["text"] }),
        "image" => json!({ "type": "image", "source": source }),
        _ => with_filename(part, "title", json!({ "type": "document", "source": source })),
    }
}

fn messages_of(message: &Value, source: &str) -> Vec<Value> {
    match text_of(&message["role"]) {
        "system" => Vec::new(),
        "user" => {
            let content: Vec<Value> = content_of(message).iter().map(block).collect();
            vec![json!({ "role": "user", "content": content })]
        }
        "assistant" => {
            let text: String = parts(message, "text").map(|part| text_of(&part["text"])).collect();
            let calls = parts(message, "tool-call").map(|part| {
                let input = input_of(text_of(&part["input"]));
                json!({ "type": "tool_use", "id": part["callId"], "name": part["name"], "input": input })
            });
            let said = if text.is_empty() {
                Vec::new()
            } else {
                vec![json!({ "type": "text", "text": text })]
            };
            let content = with_provider_data(message, source, said, calls.collect(), thinking_of);
            if content.is_empty() {
                Vec::new()
            } else {
                vec![json!({ "role": "assistant", "content": content })]
            }
        }
        _ => {
            let content: Vec<Value> = parts(message, "tool-result")
                .map(|result| {
                    let output = output_text(&result["output"]);
                    // Tool content: the output's text first, then one block per part.
                    let content = match result["content"].as_array() {
                        Some(content) => std::iter::once(json!({ "type": "text", "text": output }))
                            .chain(content.iter().map(block))
                            .collect(),
                        None => output,
                    };
                    let mut sent = json!({
                        "type": "tool_result",
                        "tool_use_id": result["callId"],
                        "content": content,
                    });
                    if result["kind"] == "error" {
                        sent["is_error"] = json!(true);
                    }
                    sent
                })
                .collect();
            vec![json!({ "role": "user", "content": content })]
        }
    }
}

fn tool_choice_of(choice: &Value) -> Value {
    match (choice.get("name"), choice.as_str()) {
        (Some(name), _) => json!({ "type": "tool", "name": name }),
        (None, Some("required")) => json!({ "type": "any" }),
        (None, _) => json!({ "type": choice }),
    }
}

/// The streamed body for `model_id`, sending back the provider data of `source` only.
/// `max_tokens` is `max_tokens`, or the request's `maxOutputTokens` when smaller.
pub(crate) fn messages_body(
    model_id: &str,
    request: &Value,
    source: &str,
    max_tokens: u64,
) -> JsonObject {
    let mut body = object(json!({ "model": model_id }));
    let system: Vec<Value> = messages(request)
        .iter()
        .filter(|message| message["role"] == "system")
        .map(|message| json!({ "type": "text", "text": message["content"] }))
        .collect();
    if !system.is_empty() {
        body.insert("system".to_owned(), json!(system));
    }
    let sent: Vec<Value> =
        messages(request).iter().flat_map(|message| messages_of(message, source)).collect();
    body.insert("messages".to_owned(), json!(sent));
    add_tools(
        &mut body,
        request,
        |tool| json!({ "name": tool["name"], "description": tool["description"], "input_schema": tool["inputSchema"] }),
        tool_choice_of,
    );
    if request["responseFormat"]["type"] == "json" {
        let format =
            json!({ "type": "json_schema", "schema": request["responseFormat"]["schema"] });
        body.insert("output_config".to_owned(), json!({ "format": format }));
    }
    let limit = request["maxOutputTokens"].as_u64().unwrap_or(max_tokens);
    body.insert("max_tokens".to_owned(), json!(max_tokens.min(limit)));
    body.insert("stream".to_owned(), json!(true));
    body
}
