// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/configure-the-provider.test.ts
//!
//! User task: point the provider at your endpoint, wherever it runs, and name it. `base_url` is
//! required (there is no default) and may carry a query such as `?api-version=…`, kept after
//! each path; `name` prefixes every model id. Building the provider and its models sends
//! nothing; a broken configuration is a `config_invalid` error at once.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{BoxError, EmbeddingRequest, ErrorCode, LugosError, TranscriptionRequest};
use lugos_provider_http::{
    CredentialOptions, HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, JsonObject,
    MessagesOptions, ModelOptions, ResponsesOptions, http_provider,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Answer, ask, parts, reply, response_of};

/// How an endpoint answers a request, given its index among the requests sent.
type Answering = dyn Fn(&HttpRequest, usize) -> Answer + Send + Sync;

/// An endpoint that answers through `answer` and records the requests and the waits.
#[derive(Clone)]
struct Endpoint {
    log: Arc<Mutex<(Vec<HttpRequest>, Vec<u64>)>>,
    answer: Arc<Answering>,
}

impl Endpoint {
    fn new(answer: impl Fn(&HttpRequest, usize) -> Answer + Send + Sync + 'static) -> Self {
        Self { log: Arc::default(), answer: Arc::new(answer) }
    }

    fn requests(&self) -> Vec<HttpRequest> {
        self.log.lock().expect("unpoisoned").0.clone()
    }

    #[allow(dead_code)]
    fn sleeps(&self) -> Vec<u64> {
        self.log.lock().expect("unpoisoned").1.clone()
    }
}

impl HttpTransport for Endpoint {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let index = {
            let mut log = self.log.lock().expect("unpoisoned");
            log.0.push(request.clone());
            log.0.len() - 1
        };
        let answer = (self.answer)(&request, index);
        async move {
            match answer {
                Answer::Reply { status, headers, chunks } => {
                    Ok(response_of(status, headers, chunks))
                }
                Answer::Fail(message) => Err(message.into()),
            }
        }
        .boxed()
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.log.lock().expect("unpoisoned").1.push(ms);
        async {}.boxed()
    }
}

/// A 200 streaming `events` as server-sent events.
#[allow(dead_code)]
fn sse(events: &[Value]) -> Answer {
    let body: String =
        events.iter().map(|event| ["data: ", &event.to_string(), "\n\n"].concat()).collect();
    reply(200, &[("content-type", "text/event-stream")], &body)
}

/// The object of a JSON value.
#[allow(dead_code)]
fn object(value: Value) -> JsonObject {
    value.as_object().cloned().expect("an object")
}

/// An endpoint for every route the provider uses, keeping each URL it is sent.
fn endpoint() -> Endpoint {
    Endpoint::new(|request, _| {
        let path = request.url.split('?').next().unwrap_or_default();
        if path.ends_with("/embeddings") {
            return reply(
                200,
                &[],
                &json!({ "data": [{ "index": 0, "embedding": [1] }] }).to_string(),
            );
        }
        if path.ends_with("/audio/transcriptions") {
            return reply(200, &[], &json!({ "text": "Hello." }).to_string());
        }
        if path.ends_with("/responses") {
            sse(&[json!({ "type": "response.completed", "response": { "output": [] } })])
        } else if path.ends_with("/messages") {
            sse(&[
                json!({ "type": "message_delta", "delta": { "stop_reason": "end_turn" } }),
                json!({ "type": "message_stop" }),
            ])
        } else {
            sse(&[json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })])
        }
    })
}

fn urls(endpoint: &Endpoint) -> Vec<String> {
    endpoint.requests().into_iter().map(|request| request.url).collect()
}

fn messages(max_tokens: u64) -> MessagesOptions {
    let mut options = MessagesOptions::default();
    options.max_tokens = max_tokens;
    options
}

/// given a base URL with an api-version query and a trailing slash, when each kind of model makes
/// a request, then each path joins the base path and the query is kept
#[test]
fn paths_join_the_base_path() {
    let endpoint = endpoint();
    let config = HttpProviderConfig::new(
        "https://h.example/openai/deployments/d/?api-version=2024-10-21",
        Arc::new(endpoint.clone()),
    );
    let provider = http_provider(config).expect("a provider");

    parts(&*provider.chat("m", ModelOptions::default()).expect("a model"), ask("Hi"));
    parts(&*provider.responses("m", ResponsesOptions::default()).expect("a model"), ask("Hi"));
    parts(&*provider.messages("m", messages(10)).expect("a model"), ask("Hi"));
    let mut embed = EmbeddingRequest::default();
    embed.values = vec!["a".to_owned()];
    let embedder = provider.embedding("e", CredentialOptions::default()).expect("a model");
    block_on(embedder.embed(embed)).expect("embeddings");
    let mut transcribe = TranscriptionRequest::default();
    transcribe.audio = vec![1];
    transcribe.media_type = "audio/wav".to_owned();
    let transcriber = provider.transcription("t", CredentialOptions::default()).expect("a model");
    block_on(transcriber.transcribe(transcribe)).expect("a transcript");

    assert_eq!(
        urls(&endpoint),
        [
            "https://h.example/openai/deployments/d/chat/completions?api-version=2024-10-21",
            "https://h.example/openai/deployments/d/responses?api-version=2024-10-21",
            "https://h.example/openai/deployments/d/messages?api-version=2024-10-21",
            "https://h.example/openai/deployments/d/embeddings?api-version=2024-10-21",
            "https://h.example/openai/deployments/d/audio/transcriptions?api-version=2024-10-21",
        ]
    );
}

/// given a provider name, when models are built, then each model id is <name>:<model>,
/// openai-compatible by default, and nothing is sent until a model is used
#[test]
fn model_ids_and_no_request_until_used() {
    let endpoint = endpoint();
    let mut config =
        HttpProviderConfig::new("https://inference.example.com/v1", Arc::new(endpoint.clone()));
    config.name = "shop-inference".to_owned();
    let named = http_provider(config).expect("a provider");

    let chat = named.chat("support-model", ModelOptions::default()).expect("a model");
    assert_eq!(chat.id(), "shop-inference:support-model");
    let responses = named.responses("support-model", ResponsesOptions::default()).expect("a model");
    assert_eq!(responses.id(), "shop-inference:support-model");
    assert_eq!(
        named.messages("support-model", messages(10)).expect("a model").id(),
        "shop-inference:support-model"
    );
    assert_eq!(
        named.embedding("embedder", CredentialOptions::default()).expect("a model").id(),
        "shop-inference:embedder"
    );
    assert_eq!(
        named.transcription("listener", CredentialOptions::default()).expect("a model").id(),
        "shop-inference:listener"
    );
    let default =
        HttpProviderConfig::new("https://inference.example.com/v1", Arc::new(endpoint.clone()));
    let unnamed = http_provider(default).expect("a provider");
    assert_eq!(
        unnamed.chat("m", ModelOptions::default()).expect("a model").id(),
        "openai-compatible:m"
    );
    drop(chat.stream(ask("Hi"))); // not polled: no request
    assert_eq!(urls(&endpoint), Vec::<String>::new());
}

/// given a broken configuration, when the provider or a model is built, then it throws
/// LugosConfigError
#[test]
fn broken_configuration() {
    let base_url = "https://inference.example.com/v1";
    let transport: Arc<dyn HttpTransport> = Arc::new(endpoint());
    let with = |edit: &dyn Fn(&mut HttpProviderConfig)| {
        let mut config = HttpProviderConfig::new(base_url, transport.clone());
        edit(&mut config);
        http_provider(config)
    };
    let broken: [&dyn Fn(&mut HttpProviderConfig); 4] = [
        &|config| config.base_url = "inference.example.com/v1".to_owned(), // not absolute
        &|config| config.base_url = "https://inference.example.com/v1#chat".to_owned(), // a fragment
        &|config| config.name = String::new(),
        &|config| config.base_url = String::new(), // there is no default URL
    ];
    // A negative or fractional `max_retries` and another chat token field do not compile in Rust:
    // `u32` and `MaxTokensField`.
    for edit in broken {
        let error: LugosError = with(edit).expect_err("refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
    }
    let provider = with(&|_| {}).expect("a provider");
    let empty =
        provider.chat("", ModelOptions::default()).err().expect("an empty model id is refused");
    assert_eq!(empty.code, ErrorCode::ConfigInvalid);
}
