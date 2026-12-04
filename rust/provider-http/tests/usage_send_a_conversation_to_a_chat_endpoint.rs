// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/send-a-conversation-to-a-chat-endpoint.test.ts
//!
//! User task: know what a chat model call sends, to check an endpoint accepts it, or to stream a
//! model yourself without an agent. A chat model is a `ModelPort`: `stream(request)` posts one
//! streamed chat-completions request and yields the reply's parts.

mod support;

use lugos_core::{ModelRequest, ToolChoice};
use lugos_provider_http::{HttpProviderConfig, MaxTokensField};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{Scripted, body_of, json_parts, parts, provider_with, reply};

/// The answer of an endpoint that replies "Done.".
fn done() -> support::Answer {
    let events = [
        json!({ "choices": [{ "index": 0, "delta": { "content": "Done." } }] }),
        json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] }),
    ];
    let text: String =
        events.iter().map(|event| ["data: ", &event.to_string(), "\n\n"].concat()).collect();
    reply(200, &[("content-type", "text/event-stream")], &format!("{text}data: [DONE]\n\n"))
}

/// An endpoint that answers `count` requests with "Done." and keeps each one.
fn recording_endpoint(count: usize) -> Scripted {
    Scripted::new((0..count).map(|_| done()).collect())
}

fn chat(
    transport: &Scripted,
    edit: impl FnOnce(&mut HttpProviderConfig),
) -> Arc<dyn lugos_core::ModelPort> {
    provider_with(Arc::new(transport.clone()), |config| {
        config.base_url = "https://inference.example.com/v1".to_owned();
        edit(config);
    })
    .chat("m", Default::default())
    .expect("a chat model")
}

/// A request read from its JSON form, with no tool and a text answer.
fn request(fields: Value) -> ModelRequest {
    let mut request = json!({ "messages": [], "tools": [], "toolChoice": "auto", "responseFormat": { "type": "text" } });
    for (key, value) in fields.as_object().expect("an object") {
        request[key] = value.clone();
    }
    serde_json::from_value(request).expect("a model request")
}

fn question(text: &str) -> Value {
    json!([{ "role": "user", "content": [{ "type": "text", "text": text }] }])
}

/// given a conversation with a system message, user text, an assistant tool call and tool
/// results, when a chat model call streams it, then each message maps to its chat role, provider
/// data is left out and the reply comes back as parts
#[test]
fn messages_map_to_chat_roles() {
    let transport = recording_endpoint(1);
    let model = chat(&transport, |_| {});

    let read = parts(
        model.as_ref(),
        request(json!({ "messages": [
            { "role": "system", "content": "Be brief." },
            { "role": "user", "content": [{ "type": "text", "text": "a" }, { "type": "text", "text": "b" }] },
            { "role": "assistant", "content": [
                // State another wire format returned: chat completions has no field for it.
                { "type": "provider-data", "source": "open-responses/openai-compatible", "data": {} },
                { "type": "text", "text": "Checking." },
                { "type": "tool-call", "callId": "c1", "name": "f", "input": "{\"x\":1}" },
            ] },
            { "role": "tool", "content": [
                { "type": "tool-result", "callId": "c1", "name": "f", "kind": "value", "output": { "y": 2 } },
                { "type": "tool-result", "callId": "c2", "name": "g", "kind": "error", "output": "boom" },
            ] },
            // A tool call whose input is not JSON is sent back as the model wrote it.
            { "role": "assistant", "content": [{ "type": "tool-call", "callId": "c3", "name": "h", "input": "{" }] },
        ] })),
    );

    let requests = transport.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        body_of(&requests[0])["messages"],
        json!([
            { "role": "system", "content": "Be brief." },
            { "role": "user", "content": [{ "type": "text", "text": "a" }, { "type": "text", "text": "b" }] },
            {
                "role": "assistant",
                "content": "Checking.",
                "tool_calls": [{ "id": "c1", "type": "function", "function": { "name": "f", "arguments": "{\"x\":1}" } }],
            },
            { "role": "tool", "tool_call_id": "c1", "content": "{\"y\":2}" },
            { "role": "tool", "tool_call_id": "c2", "content": "boom" },
            {
                "role": "assistant",
                "content": null,
                "tool_calls": [{ "id": "c3", "type": "function", "function": { "name": "h", "arguments": "{" } }],
            },
        ])
    );
    assert_eq!(
        json_parts(&read),
        vec![
            json!({ "type": "text-delta", "delta": "Done." }),
            json!({ "type": "finish", "finishReason": { "unified": "stop", "raw": "stop" } }),
        ]
    );
}

/// given a request with no option set, when it is sent, then the body streams, asks for usage and
/// holds nothing else
#[test]
fn request_with_no_option() {
    let transport = recording_endpoint(1);
    let model = chat(&transport, |_| {});

    parts(model.as_ref(), request(json!({})));

    let requests = transport.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        body_of(&requests[0]),
        json!({ "model": "m", "messages": [], "stream": true, "stream_options": { "include_usage": true } })
    );
}

/// given tools and each tool choice, when a request is sent, then the tools go as functions and
/// the choice as auto, none, required or a named function
#[test]
fn tools_and_each_tool_choice() {
    let transport = recording_endpoint(4);
    let model = chat(&transport, |_| {});
    let tools = json!([{ "name": "f", "description": "d", "inputSchema": { "type": "object" } }]);

    for tool_choice in
        [json!("auto"), json!("none"), json!("required"), json!({ "type": "tool", "name": "f" })]
    {
        let mut asked = request(json!({ "messages": question("Hi"), "tools": tools }));
        asked.tool_choice = serde_json::from_value::<ToolChoice>(tool_choice).expect("a choice");
        parts(model.as_ref(), asked);
    }

    let bodies: Vec<Value> = transport.requests().iter().map(body_of).collect();
    assert_eq!(bodies.len(), 4);
    let choices: Vec<Value> = bodies.iter().map(|body| body["tool_choice"].clone()).collect();
    assert_eq!(
        choices,
        vec![
            json!("auto"),
            json!("none"),
            json!("required"),
            json!({ "type": "function", "function": { "name": "f" } })
        ]
    );
    assert_eq!(
        bodies[0]["tools"],
        json!([{ "type": "function", "function": { "name": "f", "description": "d", "parameters": { "type": "object" } } }])
    );
}

/// given a JSON response format, an output token limit, a temperature and a seed, when a request
/// is sent, then they go as response_format json_schema, the configured max tokens field,
/// temperature and seed
#[test]
fn format_limit_temperature_and_seed() {
    let schema = json!({ "type": "object", "properties": { "answer": { "type": "string" } } });
    let mut sent = Vec::new();
    // Some endpoints ignore max_tokens and honour only max_completion_tokens.
    for field in [None, Some(MaxTokensField::MaxCompletionTokens)] {
        let transport = recording_endpoint(1);
        let model = chat(&transport, |config| {
            if let Some(field) = field {
                config.max_tokens_field = field;
            }
        });
        parts(
            model.as_ref(),
            request(json!({
                "messages": question("Answer in JSON."),
                "responseFormat": { "type": "json", "schema": schema },
                "maxOutputTokens": 64,
                "temperature": 0,
                "seed": 7,
            })),
        );
        sent.extend(transport.requests().iter().map(body_of));
    }

    assert_eq!(sent.len(), 2);
    assert_eq!(
        sent[0]["response_format"],
        json!({ "type": "json_schema", "json_schema": { "name": "output", "schema": schema } })
    );
    assert_eq!(sent[0]["stream_options"], json!({ "include_usage": true }));
    assert_eq!(sent[0]["max_tokens"], json!(64));
    assert_eq!(sent[0]["temperature"].as_f64(), Some(0.0));
    assert_eq!(sent[0]["seed"], json!(7));
    assert!(sent[0].get("max_completion_tokens").is_none());
    assert_eq!(sent[1]["max_completion_tokens"], json!(64));
    assert!(sent[1].get("max_tokens").is_none());
}
