// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/chat.test.ts
//!
//! FR-P1 to FR-P6: chat over hand-written cassettes of the OpenAI-compatible SSE wire format,
//! read in place. A Rust model request carries no abort signal: a model call is aborted by
//! dropping its stream (divergence D-3), so the abort cases of FR-P4 are left out. Rust has no
//! global fetch: the caller's transport is required, so FR-P5 checks that it is the one used and
//! that nothing is read or sent before the stream is polled.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ErrorCode, ModelRequest, ModelStreamPart};
use lugos_provider_http::{
    HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, MaxTokensField,
    ProviderErrorCode, http_provider, resolvable,
};
use lugos_testing::{Fetch, NetworkAttempt, NetworkDenial, deny_network};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::{
    BASE_URL, Replay, Scripted, body_of, header_of, json_parts, parts, provider_error,
    provider_with, reply, response_of,
};

const MODEL_ID: &str = "mistral-small-3.2-24b-instruct-2506";

/// A provider over the cassettes of `folder`, with the key `test-key` and the jitter 0.5.
fn chat_over(
    replay: &Replay,
    edit: impl FnOnce(&mut HttpProviderConfig),
) -> lugos_provider_http::HttpProvider {
    provider_with(Arc::new(replay.clone()), |config| {
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
        config.random = Some(Arc::new(|| 0.5));
        edit(config);
    })
}

/// A system message, then a user one.
fn text_request() -> ModelRequest {
    let mut request = ModelRequest::default();
    request.messages = serde_json::from_value(json!([
        { "role": "system", "content": "You are terse." },
        { "role": "user", "content": [{ "type": "text", "text": "Say hello." }] }
    ]))
    .expect("messages");
    request
}

fn text_of(parts: &[ModelStreamPart]) -> String {
    parts
        .iter()
        .map(|part| match part {
            ModelStreamPart::TextDelta { delta } => delta.as_str(),
            _ => "",
        })
        .collect()
}

fn last(parts: &[ModelStreamPart]) -> Value {
    json_parts(parts).pop().unwrap_or(Value::Null)
}

/// The denial of `lugos_testing`, seen as an `HttpTransport`.
struct Denied(NetworkDenial);

impl HttpTransport for Denied {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let sent = lugos_testing::HttpRequest::new(&request.method, &request.url);
        let refused = self.0.fetch(sent);
        async move {
            let answer = refused.await?;
            Ok(response_of(answer.status, answer.headers, vec![answer.body]))
        }
        .boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

/// FR-P1: given chat SSE cassettes in both usage styles, when they are streamed, then text
/// deltas, the last reported usage and the mapped finish reason come out
#[test]
fn both_usage_styles() {
    for name in ["chat-text-final-usage", "chat-text-inline-usage"] {
        let replay = Replay::new(name);
        let chat = chat_over(&replay, |_| {}).chat(MODEL_ID, Default::default()).expect("a model");
        let parts = parts(chat.as_ref(), text_request());

        assert_eq!(text_of(&parts), "Hello, world.", "{name}");
        let deltas =
            parts.iter().filter(|part| matches!(part, ModelStreamPart::TextDelta { .. })).count();
        assert!(deltas > 1, "{name}");
        assert_eq!(
            last(&parts),
            json!({
                "type": "finish",
                "finishReason": { "unified": "stop", "raw": "stop" },
                "usage": { "inputTokens": 12, "outputTokens": 4 }
            })
        );
    }
}

/// FR-P2: given tool-call fragments keyed by index for two calls in parallel, when they are
/// streamed, then two complete tool-call parts come out with JSON input
#[test]
fn parallel_tool_calls() {
    let replay = Replay::new("chat-tool-calls");
    let chat = chat_over(&replay, |_| {}).chat(MODEL_ID, Default::default()).expect("a model");
    let object_of = |key: &str| json!({ "type": "object", "properties": { key: { "type": "string" } }, "required": [key] });
    let mut request = ModelRequest::default();
    request.messages = serde_json::from_value(json!([
        { "role": "user", "content": [{ "type": "text", "text": "Weather and time in Paris?" }] }
    ]))
    .expect("messages");
    request.tools = serde_json::from_value(json!([
        { "name": "get_weather", "description": "The current weather in a city.", "inputSchema": object_of("city") },
        { "name": "get_time", "description": "The current time in a time zone.", "inputSchema": object_of("tz") }
    ]))
    .expect("tools");
    let parts = parts(chat.as_ref(), request);

    assert_eq!(
        json_parts(&parts),
        vec![
            json!({ "type": "tool-call", "callId": "call_a", "name": "get_weather", "input": "{\"city\":\"Paris\"}" }),
            json!({ "type": "tool-call", "callId": "call_b", "name": "get_time", "input": "{\"tz\":\"CET\"}" }),
            json!({
                "type": "finish",
                "finishReason": { "unified": "tool-calls", "raw": "tool_calls" },
                "usage": { "inputTokens": 80, "outputTokens": 30 }
            }),
        ]
    );
}

/// FR-P3: given responseFormat json, when a request is sent, then its body contains
/// response_format { type: 'json_schema', … } and stream_options.include_usage
#[test]
fn json_response_format() {
    let replay = Replay::new("chat-json-format");
    let chat = chat_over(&replay, |_| {}).chat(MODEL_ID, Default::default()).expect("a model");
    let schema = json!({
        "type": "object",
        "properties": { "city": { "type": "string" }, "country": { "type": "string" } },
        "required": ["city", "country"]
    });
    let mut request = ModelRequest::default();
    request.messages = serde_json::from_value(json!([
        { "role": "user", "content": [{ "type": "text", "text": "Give a city and its country." }] }
    ]))
    .expect("messages");
    request.response_format =
        serde_json::from_value(json!({ "type": "json", "schema": schema })).expect("a format");
    request.max_output_tokens = Some(64);
    request.temperature = Some(0.0);
    request.seed = Some(7);
    let parts = parts(chat.as_ref(), request);

    let sent = replay.requests();
    assert_eq!(sent.len(), 1);
    let body = body_of(&sent[0]);
    assert_eq!(
        body["response_format"],
        json!({ "type": "json_schema", "json_schema": { "name": "output", "schema": schema } })
    );
    assert_eq!(body["stream"], json!(true));
    assert_eq!(body["stream_options"], json!({ "include_usage": true }));
    assert_eq!(text_of(&parts), "{\"city\":\"Paris\",\"country\":\"France\"}");
}

/// FR-P4: given a 429 with Retry-After then a 200, a 503 three times with maxRetries 2, a 401 and
/// an abort, when the provider calls, then it retries with the injected sleep, gives up after 2
/// retries with a ProviderError, and never retries the 401 or the abort, parsing both error
/// envelopes
#[test]
fn retries_and_error_envelopes() {
    // A 429 with Retry-After, then a 200: one retry after the advertised delay.
    let rate_limited = Replay::new("retry-429");
    let chat =
        chat_over(&rate_limited, |_| {}).chat(MODEL_ID, Default::default()).expect("a model");
    let recovered = parts(chat.as_ref(), text_request());
    assert_eq!(rate_limited.requests().len(), 2);
    assert_eq!(rate_limited.sleeps(), vec![2000]);
    assert_eq!(text_of(&recovered), "Hello, world.");
    assert!(matches!(recovered.last(), Some(ModelStreamPart::Finish { .. })));

    // A 503 three times with maxRetries 2: three requests, two sleeps, then a ProviderError
    // parsed from the legacy `{ object: 'error', … }` envelope.
    let overloaded = Replay::new("retry-503");
    let chat = chat_over(&overloaded, |config| config.max_retries = 2)
        .chat(MODEL_ID, Default::default())
        .expect("a model");
    let failed = parts(chat.as_ref(), text_request());
    assert_eq!(overloaded.requests().len(), 3);
    assert_eq!(overloaded.sleeps().len(), 2);
    assert_eq!(failed.len(), 1);
    let legacy = provider_error(&failed[0]);
    assert_eq!(legacy.status, 503);
    assert_eq!(legacy.code, ProviderErrorCode::ProviderError);
    assert_eq!(legacy.provider_code.as_deref(), Some("service_unavailable"));
    assert!(legacy.retryable);
    assert_eq!(legacy.message, "The model is overloaded.");

    // A 401: no retry, and a ProviderError parsed from the `{ error: { … } }` envelope.
    let unauthorized = Replay::new("error-401");
    let chat =
        chat_over(&unauthorized, |_| {}).chat(MODEL_ID, Default::default()).expect("a model");
    let denied = parts(chat.as_ref(), text_request());
    assert_eq!(unauthorized.requests().len(), 1);
    assert_eq!(unauthorized.sleeps(), Vec::<u64>::new());
    let rejected = provider_error(denied.first().expect("an error part"));
    assert_eq!(rejected.status, 401);
    assert_eq!(rejected.code, ProviderErrorCode::ProviderError);
    assert_eq!(rejected.provider_code.as_deref(), Some("invalid_api_key"));
    assert!(!rejected.retryable);
    assert_eq!(rejected.message, "Incorrect API key provided.");
    // The abort cases (while waiting to retry, and before the call) have no Rust counterpart: a
    // model call is aborted by dropping its stream (divergence D-3).
}

/// FR-P5: given the provider configuration, when it is constructed and used, then it throws
/// without baseURL, reads apiKey() at every request, uses a supplied fetch, otherwise reads
/// globalThis.fetch at call time, and performs no I/O at construction
#[test]
fn configuration_and_no_io_at_construction() {
    let unused = Arc::new(Scripted::new(Vec::new()));
    let error = http_provider(HttpProviderConfig::new("", unused)).expect_err("no baseURL");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);

    // A supplied transport is used, and the key is read once per request.
    let reads = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&reads);
    let api_key = resolvable(move || {
        let read = counted.fetch_add(1, Ordering::SeqCst) + 1;
        async move { Ok(format!("key-{read}")) }
    });
    let (one, two) = (Replay::new("chat-text-final-usage"), Replay::new("chat-text-final-usage"));
    let build = |replay: &Replay| {
        let mut config = HttpProviderConfig::new(BASE_URL, Arc::new(replay.clone()));
        config.api_key = Some(Arc::clone(&api_key));
        http_provider(config)
            .expect("a provider")
            .chat(MODEL_ID, Default::default())
            .expect("a model")
    };
    let (first, second) = (build(&one), build(&two));
    assert_eq!(reads.load(Ordering::SeqCst), 0);
    parts(first.as_ref(), text_request());
    parts(second.as_ref(), text_request());
    assert_eq!(reads.load(Ordering::SeqCst), 2);
    let authorizations: Vec<Option<String>> = one
        .requests()
        .iter()
        .chain(&two.requests())
        .map(|request| header_of(request, "authorization"))
        .collect();
    assert_eq!(
        authorizations,
        vec![Some("Bearer key-1".to_owned()), Some("Bearer key-2".to_owned())]
    );

    // Nothing is read or sent before the stream is polled; the refusal becomes an error part.
    let key_reads = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&key_reads);
    let denial = deny_network();
    let mut config = HttpProviderConfig::new(BASE_URL, Arc::new(Denied(denial.clone())));
    config.api_key = Some(resolvable(move || {
        counted.fetch_add(1, Ordering::SeqCst);
        async { Ok("test-key".to_owned()) }
    }));
    config.max_retries = 0;
    let lazy = http_provider(config)
        .expect("a provider")
        .chat(MODEL_ID, Default::default())
        .expect("a model");
    assert_eq!(lazy.id(), format!("openai-compatible:{MODEL_ID}"));
    let stream = lazy.stream(text_request());
    assert_eq!(denial.attempts(), Vec::<NetworkAttempt>::new());
    assert_eq!(key_reads.load(Ordering::SeqCst), 0);
    let parts: Vec<ModelStreamPart> =
        futures::executor::block_on(futures::StreamExt::collect(stream));
    assert_eq!(
        denial.attempts(),
        vec![NetworkAttempt {
            api: "fetch".to_owned(),
            target: format!("{BASE_URL}/chat/completions")
        }]
    );
    assert_eq!(parts.len(), 1);
    provider_error(&parts[0]);
}

/// FR-P6: given a stream EOF without [DONE] or a finish reason, when the stream is read, then
/// finish { unified: 'interrupted' } comes out
#[test]
fn eof_is_interrupted() {
    let replay = Replay::new("chat-eof-interrupted");
    let chat = chat_over(&replay, |_| {}).chat(MODEL_ID, Default::default()).expect("a model");
    let parts = parts(chat.as_ref(), text_request());

    assert_eq!(text_of(&parts), "Hello, wor");
    assert_eq!(
        last(&parts),
        json!({ "type": "finish", "finishReason": { "unified": "interrupted" } })
    );
}

/// FR-RV3: given httpProvider over recordReplay and hand-written cassettes, a model call with
/// maxOutputTokens: 64 and maxTokensField: 'max_completion_tokens', the same with the default, and
/// a provider built with maxTokensField: 'max_output', when the model calls run and the provider is
/// built, then the first request body holds max_completion_tokens: 64 and no max_tokens, the
/// default's holds max_tokens: 64 and no max_completion_tokens, the invalid field throws
/// LugosConfigError, and denyNetwork records 0 attempts
#[test]
fn max_tokens_field() {
    let mut request = text_request();
    request.max_output_tokens = Some(64);
    let completion = Replay::new("chat-max-completion-tokens");
    let chosen = chat_over(&completion, |config| {
        config.max_tokens_field = MaxTokensField::MaxCompletionTokens;
    })
    .chat(MODEL_ID, Default::default())
    .expect("a model");
    let chosen_parts = parts(chosen.as_ref(), request.clone());
    let defaults = Replay::new("chat-max-tokens");
    let fallback =
        chat_over(&defaults, |_| {}).chat(MODEL_ID, Default::default()).expect("a model");
    let fallback_parts = parts(fallback.as_ref(), request);

    assert_eq!((completion.requests().len(), defaults.requests().len()), (1, 1));
    let chosen_body = body_of(&completion.requests()[0]);
    assert_eq!(chosen_body["max_completion_tokens"], json!(64));
    assert!(chosen_body.get("max_tokens").is_none());
    let default_body = body_of(&defaults.requests()[0]);
    assert_eq!(default_body["max_tokens"], json!(64));
    assert!(default_body.get("max_completion_tokens").is_none());
    assert_eq!(
        [text_of(&chosen_parts), text_of(&fallback_parts)],
        ["Hello, world.", "Hello, world."]
    );
    // 'max_output' is not a MaxTokensField: the enum refuses it at compile time. The replaying
    // transports are the only ones, so no request can reach the network.
}

/// The recorded `live/chat-json-schema-strict` reply, a whole `chat.completion` object, served as
/// the single event of a stream, so that the chunk fold reads its usage.
fn recorded_reply() -> Scripted {
    let path = support::cassettes("live/chat-json-schema-strict")
        .join("001-post-00000000-0000-4000-8000-000000000000-v1-chat-completions.json");
    let cassette: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("readable")).expect("JSON");
    let body = format!(
        "data: {}\n\ndata: [DONE]\n\n",
        cassette["response"]["body"].as_str().expect("a text body")
    );
    Scripted::new(vec![reply(200, &[("content-type", "text/event-stream")], &body)])
}

/// FR-RES3: given a Chat Completions stream whose final chunk reports the cached, cache-write and
/// reasoning token details, the cassette chat-text-final-usage, and the recorded reply with
/// completion_tokens_details null, when each stream is read, then the first finish holds the three
/// detail counts, the second only the totals, and the third no reasoningTokens
#[test]
fn usage_details() {
    let detailed = Replay::new("chat-usage-details");
    let chat = chat_over(&detailed, |_| {}).chat(MODEL_ID, Default::default()).expect("a model");
    assert_eq!(
        last(&parts(chat.as_ref(), text_request())),
        json!({
            "type": "finish",
            "finishReason": { "unified": "stop", "raw": "stop" },
            "usage": {
                "inputTokens": 20,
                "outputTokens": 9,
                "cachedInputTokens": 8,
                "cacheWriteInputTokens": 3,
                "reasoningTokens": 5
            }
        })
    );
    let plain = Replay::new("chat-text-final-usage");
    let chat = chat_over(&plain, |_| {}).chat(MODEL_ID, Default::default()).expect("a model");
    assert_eq!(
        last(&parts(chat.as_ref(), text_request()))["usage"],
        json!({ "inputTokens": 12, "outputTokens": 4 })
    );
    let recorded = provider_with(Arc::new(recorded_reply()), |_| {})
        .chat(MODEL_ID, Default::default())
        .expect("a model");
    let finish = last(&parts(recorded.as_ref(), text_request()));
    assert_eq!(finish["type"], json!("finish"));
    assert_eq!(finish["usage"]["inputTokens"], json!(12));
    assert_eq!(finish["usage"]["outputTokens"], json!(15));
    assert!(finish["usage"].get("reasoningTokens").is_none());
}
