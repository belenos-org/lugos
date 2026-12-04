// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/use-a-provider-prompt-cache.test.ts
//!
//! User task: use a provider's prompt cache. Cache hints are `body` fields: a top-level
//! `cache_control: { type: 'ephemeral' }` on the Messages API, and a `prompt_cache_key` on chat
//! completions and Open Responses. A key per tenant goes in a per-run model built with its own
//! `body`, which keeps the agent model's id. Cached reads come back as `cached_input_tokens`, a
//! part of `input_tokens`.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{AgentOptions, BoxError, Budget, RunOptions, define_agent};
use lugos_provider_http::{HttpRequest, HttpResponse, HttpTransport, JsonObject};
use lugos_provider_http::{MessagesOptions, ModelOptions, Supplied};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{body_of, provider_with, response_of};

/// A streamed reply holding `events`, one `data` field each.
fn sse(events: &[Value]) -> HttpResponse {
    let text: String =
        events.iter().map(|event| ["data: ", &event.to_string(), "\n\n"].concat()).collect();
    let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
    response_of(200, headers, vec![text.into_bytes()])
}

/// An endpoint that keeps each body and answers with a reply whose prefix was cached.
#[derive(Clone, Default)]
struct Endpoint(Arc<Mutex<Vec<HttpRequest>>>);

impl Endpoint {
    fn bodies(&self) -> Vec<Value> {
        self.0.lock().expect("unpoisoned").iter().map(body_of).collect()
    }
}

impl HttpTransport for Endpoint {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let messages = request.url.ends_with("/messages");
        self.0.lock().expect("unpoisoned").push(request);
        let events = if messages {
            vec![
                json!({ "type": "message_start", "message": { "usage": { "input_tokens": 4, "cache_read_input_tokens": 900 } } }),
                json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text", "text": "" } }),
                json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "Paris." } }),
                json!({ "type": "content_block_stop", "index": 0 }),
                json!({ "type": "message_delta", "delta": { "stop_reason": "end_turn" }, "usage": { "output_tokens": 3 } }),
                json!({ "type": "message_stop" }),
            ]
        } else {
            vec![
                json!({ "choices": [{ "index": 0, "delta": { "content": "Paris." }, "finish_reason": "stop" }] }),
                json!({
                    "choices": [],
                    "usage": { "prompt_tokens": 904, "completion_tokens": 3, "prompt_tokens_details": { "cached_tokens": 900 } },
                }),
            ]
        };
        async move { Ok(sse(&events)) }.boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

fn object(value: Value) -> JsonObject {
    value.as_object().cloned().expect("an object")
}

fn base_url(config: &mut lugos_provider_http::HttpProviderConfig) {
    config.base_url = "https://inference.example.com/v1".to_owned();
}

/// given a Messages model with a top-level cache_control in body, when an agent runs, then the
/// body holds the mark and the run usage counts the cached reads
#[test]
fn messages_cache_control() {
    let endpoint = Endpoint::default();
    let mut options = MessagesOptions::default();
    options.max_tokens = 512;
    options.model.body =
        Some(Supplied::Value(object(json!({ "cache_control": { "type": "ephemeral" } }))));
    let model = provider_with(Arc::new(endpoint.clone()), base_url)
        .messages("m", options)
        .expect("a model");
    let mut settings = AgentOptions::<()>::default();
    settings.name = "guide".to_owned();
    settings.instructions = Some("You answer questions about the city guide below. …".to_owned());
    let agent = define_agent(model, Budget::new(2), settings).expect("a valid agent");

    let run = agent.run("What is the capital of France?", RunOptions::default()).expect("a run");
    let result = futures::executor::block_on(run.result());

    assert_eq!(
        endpoint.bodies().first().map(|body| body["cache_control"].clone()),
        Some(json!({ "type": "ephemeral" }))
    );
    assert_eq!(
        json!(result.usage),
        json!({ "inputTokens": 904, "outputTokens": 3, "cachedInputTokens": 900 })
    );
}

/// given a chat model, when each tenant runs with a per-run model whose body holds its
/// prompt_cache_key, then each body holds its tenant key; a per-run model with another id is
/// refused
#[test]
fn a_cache_key_per_tenant() {
    let endpoint = Endpoint::default();
    let provider = provider_with(Arc::new(endpoint.clone()), base_url);
    let mut settings = AgentOptions::<()>::default();
    settings.name = "guide".to_owned();
    let model = provider.chat("m", ModelOptions::default()).expect("a model");
    let agent = define_agent(model, Budget::new(2), settings).expect("a valid agent");

    for tenant in ["tenant-a", "tenant-b"] {
        let mut options = ModelOptions::default();
        options.body =
            Some(Supplied::Value(object(json!({ "prompt_cache_key": format!("guide-{tenant}") }))));
        let mut run = RunOptions::default();
        run.model = Some(provider.chat("m", options).expect("a model"));
        let run = agent.run("What is the capital of France?", run).expect("a run");
        futures::executor::block_on(run.result());
    }

    let keys: Vec<Value> =
        endpoint.bodies().iter().map(|body| body["prompt_cache_key"].clone()).collect();
    assert_eq!(keys, [json!("guide-tenant-a"), json!("guide-tenant-b")]);
    // The per-run model must keep the agent model's id: build it from the same model name.
    let mut other = RunOptions::default();
    other.model = Some(provider.chat("other", ModelOptions::default()).expect("a model"));
    let error = agent.run("Hi", other).err().expect("another id refused");
    assert!(error.message.contains("same") || error.message.contains("id"), "{}", error.message);
}
