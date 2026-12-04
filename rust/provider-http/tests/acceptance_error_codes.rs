// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/error-codes.test.ts
//!
//! FR-RES6 to FR-RES11 (ADR 0015, sections 5 and 6): the codes a provider failure gets, on the
//! three wire formats, over the reference's hand-written cassettes, read in place.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{AgentEvent, AgentOptions, Budget, ModelPort, ModelRequest, ModelStreamPart};
use lugos_core::{RunOptions, define_agent};
use lugos_provider_http::{HttpProviderConfig, MessagesOptions, ProviderError, ProviderErrorCode};
use lugos_provider_http::{ResponsesOptions, resolvable};
use lugos_testing::{fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Replay, json_parts, provider_error, provider_with};

const CHAT_MODEL: &str = "mistral-small-3.2-24b-instruct-2506";

#[derive(Clone, Copy, Debug)]
enum Format {
    Chat,
    Messages,
    Responses,
}

/// The model of `format` over the cassettes `name`, with the provider's other options set by
/// `edit`, and its transport.
fn over(
    format: Format,
    name: &str,
    edit: impl FnOnce(&mut HttpProviderConfig),
) -> (Arc<dyn ModelPort>, Replay) {
    let replay = Replay::new(name);
    let provider = provider_with(Arc::new(replay.clone()), |config| {
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
        edit(config);
    });
    let model = match format {
        Format::Chat => provider.chat(CHAT_MODEL, Default::default()),
        Format::Messages => {
            let mut options = MessagesOptions::default();
            options.max_tokens = 512;
            provider.messages("m", options)
        }
        Format::Responses => provider.responses("m", ResponsesOptions::default()),
    };
    (model.expect("a model"), replay)
}

/// The request each cassette holds: with the system text, except on the Messages API.
fn request_for(format: Format) -> ModelRequest {
    let mut messages = Vec::new();
    if !matches!(format, Format::Messages) {
        messages.push(json!({ "role": "system", "content": "You are terse." }));
    }
    messages.push(json!({ "role": "user", "content": [{ "type": "text", "text": "Say hello." }] }));
    serde_json::from_value(json!({
        "messages": messages,
        "tools": [],
        "toolChoice": "auto",
        "responseFormat": { "type": "text" },
    }))
    .expect("a request")
}

/// One model call: its parts, its last error and the number of requests sent.
struct Called {
    parts: Vec<ModelStreamPart>,
    error: Option<ProviderError>,
    requests: usize,
}

fn call(format: Format, name: &str, edit: impl FnOnce(&mut HttpProviderConfig)) -> Called {
    let (model, replay) = over(format, name, edit);
    let parts: Vec<ModelStreamPart> = block_on(model.stream(request_for(format)).collect());
    let error = parts.last().filter(|part| matches!(part, ModelStreamPart::Error { .. }));
    let error = error.map(provider_error);
    Called { parts, error, requests: replay.requests().len() }
}

fn last(parts: &[ModelStreamPart]) -> Value {
    json_parts(parts).pop().unwrap_or(Value::Null)
}

/// Runs an agent over the cassettes `name`; returns its last event.
fn run_over(format: Format, name: &str) -> Option<AgentEvent> {
    let mut options = AgentOptions::<()>::default();
    options.name = "a".to_owned();
    if !matches!(format, Format::Messages) {
        options.instructions = Some("You are terse.".to_owned());
    }
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("id-")));
    let (model, _) = over(format, name, |config| config.max_retries = 0);
    let agent = define_agent(model, Budget::new(2), options).expect("a valid agent");
    let run = agent.run("Say hello.", RunOptions::default()).expect("a run");
    let events: Vec<AgentEvent> = block_on(run.collect());
    events.into_iter().last()
}

/// The fields of a provider error the reference matches.
fn fields(error: Option<&ProviderError>) -> Option<(ProviderErrorCode, bool, u16)> {
    error.map(|error| (error.code, error.retryable, error.status))
}

/// FR-RES6: given a Chat Completions 400 with code context_length_exceeded, a Messages 400
/// invalid_request_error whose message is prompt is too long, and an Open Responses 400
/// invalid_request with no code, when each model call is made, then the first two error parts
/// carry a ProviderError coded context_overflow, not retryable, with the raw status and provider
/// code, after one request each, and the third stays provider_error
#[test]
fn context_overflow() {
    let chat = call(Format::Chat, "chat-errors/context-overflow", |_| {});
    assert_eq!(fields(chat.error.as_ref()), Some((ProviderErrorCode::ContextOverflow, false, 400)));
    let provider_code = chat.error.as_ref().and_then(|error| error.provider_code.clone());
    assert_eq!(provider_code.as_deref(), Some("context_length_exceeded"));
    assert_eq!(chat.requests, 1);

    let messages = call(Format::Messages, "messages-errors/context-overflow", |_| {});
    assert_eq!(
        fields(messages.error.as_ref()),
        Some((ProviderErrorCode::ContextOverflow, false, 400))
    );
    let provider_code = messages.error.as_ref().and_then(|error| error.provider_code.clone());
    assert_eq!(provider_code.as_deref(), Some("invalid_request_error"));
    assert_eq!(messages.requests, 1);

    let responses = call(Format::Responses, "responses-errors/invalid-request", |_| {});
    assert_eq!(
        fields(responses.error.as_ref()),
        Some((ProviderErrorCode::ProviderError, false, 400))
    );
    let provider_code = responses.error.as_ref().and_then(|error| error.provider_code.clone());
    assert_eq!(provider_code.as_deref(), Some("invalid_request"));
}

/// FR-RES7: given 429s coded rate_limit_exceeded (Chat Completions), rate_limit_error (Messages)
/// and too_many_requests (Open Responses), and the cassette retry-429, when each model call is made
/// with maxRetries 0, then retry-429 with maxRetries 1, then each ProviderError is coded
/// rate_limited and retryable, and retry-429 is retried once and ends in its 200 reply
#[test]
fn rate_limited() {
    for (format, name) in [
        (Format::Chat, "chat-errors/rate-limited"),
        (Format::Messages, "messages-errors/rate-limited"),
        (Format::Responses, "responses-errors/too-many-requests"),
    ] {
        let called = call(format, name, |config| config.max_retries = 0);
        assert_eq!(
            fields(called.error.as_ref()),
            Some((ProviderErrorCode::RateLimited, true, 429)),
            "{name}"
        );
        assert_eq!(called.requests, 1, "{name}");
    }
    let retried = call(Format::Chat, "retry-429", |config| config.max_retries = 1);
    assert_eq!(retried.requests, 2);
    let last = last(&retried.parts);
    assert_eq!(last["type"], "finish");
    assert_eq!(last["finishReason"]["unified"], "stop");
}

/// FR-RES8: given 429s coded insufficient_quota and monthly_spend_limit_exceeded (Chat
/// Completions) and a Messages rate_limit_error whose details.error_code is
/// enforced_spend_limit_reached, when each model call is made with maxRetries 2, then each
/// ProviderError is coded quota_exceeded and not retryable, after exactly one request
#[test]
fn quota_exceeded() {
    for (format, name) in [
        (Format::Chat, "chat-errors/insufficient-quota"),
        (Format::Chat, "chat-errors/monthly-spend-limit"),
        (Format::Messages, "messages-errors/spend-limit"),
    ] {
        let called = call(format, name, |config| config.max_retries = 2);
        assert_eq!(
            fields(called.error.as_ref()),
            Some((ProviderErrorCode::QuotaExceeded, false, 429)),
            "{name}"
        );
        assert_eq!(called.requests, 1, "{name}");
    }
}

/// FR-RES9: given a Messages 529 overloaded_error then a 200, a Messages 200 whose stream holds an
/// overloaded_error event, and a Chat Completions 503 coded server_is_overloaded, when each model
/// call is made with maxRetries 1, the last with maxRetries 0, then the 529 is retried and the
/// reply is the 200, the in-stream error part is coded overloaded and retryable after one request,
/// and the 503 is coded overloaded
#[test]
fn overloaded() {
    let retried =
        call(Format::Messages, "messages-errors/overloaded-then-reply", |c| c.max_retries = 1);
    assert_eq!(retried.requests, 2);
    let last = last(&retried.parts);
    assert_eq!(last["type"], "finish");
    assert_eq!(last["finishReason"], json!({ "unified": "stop", "raw": "end_turn" }));

    let in_stream =
        call(Format::Messages, "messages-errors/overloaded-in-stream", |c| c.max_retries = 1);
    assert_eq!(fields(in_stream.error.as_ref()), Some((ProviderErrorCode::Overloaded, true, 200)));
    assert_eq!(in_stream.requests, 1);

    let busy = call(Format::Chat, "chat-errors/server-overloaded", |c| c.max_retries = 0);
    assert_eq!(fields(busy.error.as_ref()), Some((ProviderErrorCode::Overloaded, true, 503)));
    let provider_code = busy.error.as_ref().and_then(|error| error.provider_code.clone());
    assert_eq!(provider_code.as_deref(), Some("server_is_overloaded"));
}

/// FR-RES10: given a 500 with the header x-should-retry: false, and the cassette auth-retry-503,
/// when each model call is made with maxRetries 2, then the 500 gives provider_error, not
/// retryable, after one request, and auth-retry-503 is retried as before
#[test]
fn should_retry_false() {
    let refused = call(Format::Chat, "chat-errors/should-retry-false", |c| c.max_retries = 2);
    assert_eq!(
        fields(refused.error.as_ref()),
        Some((ProviderErrorCode::ProviderError, false, 500))
    );
    assert_eq!(refused.requests, 1);

    let keys = Arc::new(Mutex::new(vec!["k1", "k2"]));
    let retried = call(Format::Chat, "auth-retry-503", |config| {
        config.max_retries = 2;
        config.api_key = Some(resolvable(move || {
            let mut keys = keys.lock().expect("unpoisoned");
            let key = if keys.is_empty() { "none" } else { keys.remove(0) };
            async move { Ok(key.to_owned()) }
        }));
    });
    assert_eq!(retried.requests, 2);
    let last = last(&retried.parts);
    assert_eq!(last["type"], "finish");
    assert_eq!(last["finishReason"]["unified"], "stop");
}

/// FR-RES11: given a 401 cassette, unresolvable credentials, the cassette messages-stop/refusal,
/// then an agent on each FR-RES6 to FR-RES9 cassette, when each runs, then the 401 stays
/// provider_error, credentials stay credentials_unavailable, the refusal stays a content-filter
/// finish whose run ends with model_incomplete, and each agent run.error carries the new code
#[test]
fn earlier_codes_stay() {
    let unauthorized = call(Format::Chat, "error-401", |_| {});
    let error = unauthorized.error.as_ref();
    assert_eq!(error.map(|e| (e.code, e.status)), Some((ProviderErrorCode::ProviderError, 401)));

    let locked = call(Format::Chat, "error-401", |config| {
        config.api_key = Some(resolvable(|| async { Ok(String::new()) }));
    });
    let error = locked.error.as_ref();
    assert_eq!(
        error.map(|e| (e.code, e.retryable)),
        Some((ProviderErrorCode::CredentialsUnavailable, false))
    );
    assert_eq!(locked.requests, 0);

    let refusal = call(Format::Messages, "messages-stop/refusal", |_| {});
    let last = last(&refusal.parts);
    assert_eq!(last["type"], "finish");
    assert_eq!(last["finishReason"], json!({ "unified": "content-filter", "raw": "refusal" }));
    let ended = run_over(Format::Messages, "messages-stop/refusal").map(|event| json!(event));
    let ended = ended.unwrap_or(Value::Null);
    assert_eq!(ended["type"], "run.error");
    assert_eq!(ended["error"]["code"], "model_incomplete");

    let codes: Vec<String> = [
        (Format::Chat, "chat-errors/context-overflow"),
        (Format::Messages, "messages-errors/context-overflow"),
        (Format::Chat, "chat-errors/rate-limited"),
        (Format::Messages, "messages-errors/rate-limited"),
        (Format::Responses, "responses-errors/too-many-requests"),
        (Format::Chat, "chat-errors/insufficient-quota"),
        (Format::Chat, "chat-errors/monthly-spend-limit"),
        (Format::Messages, "messages-errors/spend-limit"),
        (Format::Messages, "messages-errors/overloaded-then-reply"),
        (Format::Messages, "messages-errors/overloaded-in-stream"),
        (Format::Chat, "chat-errors/server-overloaded"),
    ]
    .into_iter()
    .map(|(format, name)| match run_over(format, name) {
        Some(AgentEvent::RunError { error }) => error.code.unwrap_or_default(),
        _ => String::new(),
    })
    .collect();
    assert_eq!(
        codes,
        [
            "context_overflow",
            "context_overflow",
            "rate_limited",
            "rate_limited",
            "rate_limited",
            "quota_exceeded",
            "quota_exceeded",
            "quota_exceeded",
            "overloaded",
            "overloaded",
            "overloaded",
        ]
    );
}
