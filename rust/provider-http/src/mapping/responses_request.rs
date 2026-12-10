// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A model request as a stateless Open Responses 2026-04-24 request body (ADR 0011, section 2):
//! the whole history every step, `store: false`, no stored item referenced. Reasoning items come
//! back from this format's own provider data (ADR 0012, section 3b).

use crate::mapping::placement::with_provider_data;
use crate::mapping::request::{
    JsonObject, add_tools, address_of, content_of, copy, messages, object, output_text, parts,
    text_of, with_filename,
};
use crate::mapping::responses_stream::reasoning_item;
use serde_json::{Value, json};

/// The fields an Open Responses model call sets or depends on: the caller's `body` may not.
pub(crate) const RESPONSES_RESERVED: &[&str] = &[
    "model",
    "input",
    "tools",
    "tool_choice",
    "text",
    "max_output_tokens",
    "temperature",
    "stream",
    "store",
    "previous_response_id",
    "conversation",
    "background",
];

/// A user or tool content part as an input content item; inline media as data URLs.
fn input_part(part: &Value) -> Value {
    match text_of(&part["type"]) {
        "text" => json!({ "type": "input_text", "text": part["text"] }),
        "image" => json!({ "type": "input_image", "image_url": address_of(part) }),
        _ => with_filename(
            part,
            "filename",
            match part.get("data") {
                Some(_) => json!({ "type": "input_file", "file_data": address_of(part) }),
                None => json!({ "type": "input_file", "file_url": part["url"] }),
            },
        ),
    }
}

/// The input items of one message, at its position: tool calls follow the assistant's text.
fn items_of(message: &Value, source: &str, reasoning_text: bool) -> Vec<Value> {
    match text_of(&message["role"]) {
        "system" => vec![json!({ "type": "message", "role": "system", "content": message["content"] })],
        "user" => {
            let content: Vec<Value> = content_of(message).iter().map(input_part).collect();
            vec![json!({ "type": "message", "role": "user", "content": content })]
        }
        "assistant" => {
            let text: Vec<Value> = parts(message, "text")
                .filter(|part| !text_of(&part["text"]).is_empty())
                .map(|part| json!({ "type": "output_text", "text": part["text"] }))
                .collect();
            let calls = parts(message, "tool-call").map(|part| {
                let (id, name, input) = (&part["callId"], &part["name"], &part["input"]);
                json!({ "type": "function_call", "call_id": id, "name": name, "arguments": input })
            });
            let said = if text.is_empty() {
                Vec::new()
            } else {
                vec![json!({ "type": "message", "role": "assistant", "content": text })]
            };
            // A reasoning item goes back without its id (ADR 0012, section 3b).
            with_provider_data(message, source, said, calls.collect(), |item| reasoning_item(item, reasoning_text))
        }
        _ => parts(message, "tool-result")
            .map(|result| {
                let output = output_text(&result["output"]);
                // Tool content: the output's text first, then one item per part.
                let output = match result["content"].as_array() {
                    Some(content) => std::iter::once(json!({ "type": "input_text", "text": output }))
                        .chain(content.iter().map(input_part))
                        .collect(),
                    None => output,
                };
                json!({ "type": "function_call_output", "call_id": result["callId"], "output": output })
            })
            .collect(),
    }
}

fn tool_choice_of(choice: &Value) -> Value {
    match choice.get("name") {
        Some(name) => json!({ "type": "function", "name": name }),
        None => choice.clone(),
    }
}

/// The streamed body for `model_id`, sending back the provider data of `source` only. Options
/// left unset are omitted; `seed` has no field.
pub(crate) fn responses_body(
    model_id: &str,
    request: &Value,
    source: &str,
    reasoning_text: bool,
) -> JsonObject {
    let input: Vec<Value> = messages(request)
        .iter()
        .flat_map(|message| items_of(message, source, reasoning_text))
        .collect();
    let mut body = object(json!({ "model": model_id, "input": input }));
    add_tools(
        &mut body,
        request,
        |tool| {
            let (name, description, parameters) =
                (&tool["name"], &tool["description"], &tool["inputSchema"]);
            json!({ "type": "function", "name": name, "description": description, "parameters": parameters, "strict": false })
        },
        tool_choice_of,
    );
    if request["responseFormat"]["type"] == "json" {
        let format = json!({ "type": "json_schema", "name": "output", "schema": request["responseFormat"]["schema"] });
        body.insert("text".to_owned(), json!({ "format": format }));
    }
    // Sent as is, below the standard's minimum of 16 included: the budget lowers it.
    copy(&mut body, request, "maxOutputTokens", "max_output_tokens");
    copy(&mut body, request, "temperature", "temperature");
    body.insert("stream".to_owned(), json!(true));
    body.insert("store".to_owned(), json!(false));
    body
}
