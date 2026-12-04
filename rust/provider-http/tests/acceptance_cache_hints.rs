// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/cache-hints.test.ts
//!
//! FR-CTX25 (plan.md, M13; ADR 0016, section 12): provider cache hints are `body` fields. The
//! recorded Messages session `live-m8/messages/cache` is replayed in place with the top-level
//! `cache_control`; a chat cassette written by this test's fixture code, in a temporary folder,
//! and the generated Open Responses cassette `responses-prompt-cache-key` take `prompt_cache_key`.

mod support;

use lugos_core::{ModelPort, ModelRequest, ModelStreamPart};
use lugos_provider_http::{JsonObject, MessagesOptions, ModelOptions, ResponsesOptions};
use lugos_provider_http::{Supplied, resolvable};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{Replay, body_of, json_parts, parts, provider_with};

fn ask(system: &str, text: &str) -> ModelRequest {
    serde_json::from_value(json!({
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": [{ "type": "text", "text": text }] },
        ],
        "tools": [],
        "toolChoice": "auto",
        "responseFormat": { "type": "text" },
    }))
    .expect("a request")
}

/// The `finish` part of a model call, in its JSON form.
fn finish_of(model: &dyn ModelPort, request: ModelRequest) -> Value {
    let parts: Vec<ModelStreamPart> = parts(model, request);
    let parts = json_parts(&parts);
    parts.into_iter().find(|part| part["type"] == "finish").unwrap_or(Value::Null)
}

fn object(value: Value) -> JsonObject {
    value.as_object().cloned().expect("an object")
}

/// The chat exchange, written by this fixture code in a fresh folder: the request body and a
/// streamed reply.
fn chat_cassette() -> String {
    let dir = std::env::temp_dir().join(format!("lugos-cache-hints-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("a temporary folder");
    let chunk = |mut fields: Value| {
        fields["id"] = json!("chatcmpl-1");
        format!("data: {fields}\n\n")
    };
    let body = [
        chunk(json!({ "choices": [{ "index": 0, "delta": { "content": "Hello." }, "finish_reason": null }] })),
        chunk(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })),
        chunk(json!({
            "choices": [],
            "usage": { "prompt_tokens": 20, "completion_tokens": 2, "prompt_tokens_details": { "cached_tokens": 16 } },
        })),
        "data: [DONE]\n\n".to_owned(),
    ]
    .concat();
    let request_body = json!({
        "model": "m",
        "messages": [
            { "role": "system", "content": "You are terse." },
            { "role": "user", "content": "Say hello." },
        ],
        "stream": true,
        "stream_options": { "include_usage": true },
        "prompt_cache_key": "tenant-42-support",
    });
    let cassette = json!({
        "request": {
            "method": "POST",
            "url": "https://api.example.invalid/v1/chat/completions",
            "headers": {},
            "body": request_body.to_string(),
        },
        "response": {
            "status": 200,
            "headers": { "content-type": "text/event-stream; charset=utf-8" },
            "body": body,
        },
    });
    std::fs::write(dir.join("001-post-v1-chat-completions.json"), cassette.to_string())
        .expect("the cassette is written");
    dir.to_string_lossy().into_owned()
}

/// FR-CTX25: given the recorded session live-m8/messages/cache replayed with body: {
/// cache_control: { type: 'ephemeral' } }, and chat and Open Responses cassettes with body: {
/// prompt_cache_key }, when each model call is made, then the Messages request body holds the
/// top-level cache_control and the finish usage has cachedInputTokens, and the chat and Open
/// Responses bodies hold prompt_cache_key
#[test]
fn cache_hints_through_body() {
    // The Messages API: the recorded session sent the same long system prompt twice.
    let messages = Replay::new("live-m8/messages/cache");
    let provider = provider_with(Arc::new(messages.clone()), |config| {
        config.base_url = "https://api.anthropic.com/v1".to_owned();
        let headers = vec![("x-api-key".to_owned(), "replayed".to_owned())];
        config.headers =
            Some(Supplied::Resolve(resolvable(move || std::future::ready(Ok(headers.clone())))));
    });
    let mut options = MessagesOptions::default();
    options.max_tokens = 4096;
    options.model.body =
        Some(Supplied::Value(object(json!({ "cache_control": { "type": "ephemeral" } }))));
    let model = provider.messages("claude-opus-5-5", options).expect("a model");
    // The recorded system prompt: about 6,000 tokens of stable prefix.
    let repeated = "The reference text repeats so that the prefix can be cached. ".repeat(500);
    let system = format!("You are a terse assistant. Answer in one short sentence.\n{repeated}");
    let question = ask(&system, "What is the capital of France?");
    let finishes =
        [finish_of(model.as_ref(), question.clone()), finish_of(model.as_ref(), question)];
    let sent = messages.requests();
    assert_eq!(sent.len(), 2);
    for request in &sent {
        assert_eq!(body_of(request)["cache_control"], json!({ "type": "ephemeral" }));
    }
    for finish in &finishes {
        assert_eq!(finish["usage"]["cachedInputTokens"], 9033, "{finish}");
    }

    // Chat completions and Open Responses: a prompt cache key.
    let body = object(json!({ "prompt_cache_key": "tenant-42-support" }));
    let chat = Replay::new(&chat_cassette());
    let responses = Replay::new("responses-prompt-cache-key");
    let hello = ask("You are terse.", "Say hello.");
    let mut chat_options = ModelOptions::default();
    chat_options.body = Some(Supplied::Value(body.clone()));
    let chat_model =
        provider_with(Arc::new(chat.clone()), |_| {}).chat("m", chat_options).expect("a model");
    let chat_finish = finish_of(chat_model.as_ref(), hello.clone());
    let mut responses_options = ResponsesOptions::default();
    responses_options.model.body = Some(Supplied::Value(body));
    let responses_model = provider_with(Arc::new(responses.clone()), |_| {})
        .responses("m", responses_options)
        .expect("a model");
    let responses_finish = finish_of(responses_model.as_ref(), hello);
    for sent in [chat.requests(), responses.requests()] {
        assert_eq!(sent.len(), 1);
        assert_eq!(body_of(&sent[0])["prompt_cache_key"], "tenant-42-support");
    }
    assert_eq!(chat_finish["usage"]["cachedInputTokens"], 16);
    assert_eq!(responses_finish["type"], "finish");
}
