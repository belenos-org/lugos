// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/handle-endpoint-failures-and-retries.test.ts
//!
//! User task: know what happens when the endpoint fails, and tune the retries. A failed exchange
//! is a value, an `error` part holding a `ProviderError`. Network errors, 408, 409, 429 and 5xx
//! are retried up to `max_retries` times (default 2), after `Retry-After` or an exponential
//! backoff with jitter, waited through the transport's `sleep`.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ModelStreamPart, UnifiedFinishReason};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, JsonObject,
    ModelOptions, ProviderError, ProviderErrorCode,
};
use lugos_testing::{Fetch, NetworkDenial, deny_network};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Answer, ask, parts, provider_error, provider_with, reply, response_of};

const BASE_URL: &str = "https://inference.example.com/v1";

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

/// A reply with one text delta and the finish reason `stop`, then `[DONE]`.
fn hi() -> Answer {
    let chunk = json!({ "choices": [{ "index": 0, "delta": { "content": "Hi" }, "finish_reason": "stop" }] });
    reply(
        200,
        &[("content-type", "text/event-stream")],
        &format!("data: {chunk}\n\ndata: [DONE]\n\n"),
    )
}

/// An endpoint giving each answer of `answers` in turn, then the last one again.
fn scripted(answers: Vec<fn() -> Answer>) -> Endpoint {
    Endpoint::new(move |_, index| answers[index.min(answers.len() - 1)]())
}

fn provider(endpoint: &Endpoint, edit: impl FnOnce(&mut HttpProviderConfig)) -> HttpProvider {
    provider_with(Arc::new(endpoint.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        edit(config);
    })
}

fn drain(provider: &HttpProvider) -> Vec<ModelStreamPart> {
    parts(&*provider.chat("m", ModelOptions::default()).expect("a model"), ask("Hello?"))
}

/// given a server that keeps answering 503, when a model call runs with maxRetries 2, then it
/// makes 3 attempts with an exponential backoff and ends with an error part holding the last
/// ProviderError; with maxRetries raised to 6, the backoff doubles from 0.5 s and stops growing at
/// 8 s
#[test]
fn exponential_backoff() {
    let endpoint = scripted(vec![|| {
        reply(503, &[], &json!({ "error": { "message": "busy", "code": "busy" } }).to_string())
    }]);
    let parts = drain(&provider(&endpoint, |config| {
        config.max_retries = 2;
        config.random = Some(Arc::new(|| 0.0)); // no jitter: 0.5 s, then doubled
    }));

    assert_eq!(endpoint.requests().len(), 3);
    assert_eq!(endpoint.sleeps(), vec![500, 1_000]);
    assert_eq!(parts.len(), 1);
    assert!(
        matches!(parts[0], ModelStreamPart::Error { request_sent: Some(true), .. }),
        "{parts:?}"
    );
    let error = provider_error(&parts[0]);
    assert_eq!(error.code, ProviderErrorCode::ProviderError);
    assert_eq!(error.status, 503);
    assert_eq!(error.provider_code.as_deref(), Some("busy"));
    assert_eq!(error.message, "busy");
    assert!(error.retryable);

    // max_retries raised to 6: the backoff stops growing at 8 s.
    let down =
        scripted(vec![|| reply(503, &[], &json!({ "error": { "message": "busy" } }).to_string())]);
    drain(&provider(&down, |config| {
        config.max_retries = 6;
        config.random = Some(Arc::new(|| 0.0));
    }));

    assert_eq!(down.requests().len(), 7);
    assert_eq!(down.sleeps(), vec![500, 1_000, 2_000, 4_000, 8_000, 8_000]);
}

/// given a 429 with Retry-After then a 200, and each other Retry-After form, when the model call
/// is retried, then it waits what the server asked through the injected sleep and streams the
/// reply; seconds up to 60 are honoured, and a date or a longer wait falls back to the backoff,
/// less up to 25 % of jitter
#[test]
fn retry_after_forms() {
    let endpoint = scripted(vec![
        || {
            reply(
                429,
                &[("retry-after", "2")],
                &json!({ "error": { "message": "slow down", "code": "rate_limit" } }).to_string(),
            )
        },
        hi,
    ]);
    // A test or a scheduler can take over the wait: it is the transport's.
    let parts = drain(&provider(&endpoint, |_| {}));

    assert_eq!(endpoint.requests().len(), 2);
    assert_eq!(endpoint.sleeps(), vec![2_000]);
    assert!(
        matches!(parts.last(), Some(ModelStreamPart::Finish { finish_reason, .. }) if finish_reason.unified == UnifiedFinishReason::Stop),
        "{parts:?}"
    );

    // The other forms of Retry-After, after a 503.
    let mut waits = Vec::new();
    for (retry_after, random) in [
        (Some("0.5"), 0.9),
        (Some("Wed, 21 Oct 2026 07:28:00 GMT"), 0.0),
        (Some("3600"), 0.0),
        (None, 1.0 - f64::EPSILON),
    ] {
        let endpoint = Endpoint::new(move |_, index| match (index, retry_after) {
            (0, Some(value)) => reply(503, &[("retry-after", value)], "busy"),
            (0, None) => reply(503, &[], "busy"),
            _ => hi(),
        });
        drain(&provider(&endpoint, |config| config.random = Some(Arc::new(move || random))));
        waits.extend(endpoint.sleeps());
    }
    assert_eq!(waits, vec![500, 500, 500, 375]);
}

/// given each failing status, when a model call runs with maxRetries 1, then only 408, 409, 429
/// and 5xx are retried, and the error says whether it was worth retrying
#[test]
fn only_some_statuses_are_retried() {
    let mut seen = Vec::new();
    for status in [400, 401, 404, 408, 409, 422, 429, 500, 503] {
        let endpoint = Endpoint::new(move |_, _| {
            reply(status, &[], &json!({ "error": { "message": "no" } }).to_string())
        });
        let parts = drain(&provider(&endpoint, |config| config.max_retries = 1));
        let retryable = parts.first().and_then(|part| match part {
            ModelStreamPart::Error { error, .. } => ProviderError::from_value(error),
            _ => None,
        });
        seen.push((
            status,
            endpoint.requests().len(),
            retryable.is_some_and(|error| error.retryable),
        ));
    }
    assert_eq!(
        seen,
        [
            (400, 1, false),
            (401, 1, false),
            (404, 1, false),
            (408, 2, true),
            (409, 2, true),
            (422, 1, false),
            (429, 2, true),
            (500, 2, true),
            (503, 2, true),
        ]
    );
}

/// given the legacy error envelope and a body that is not JSON, when the model call fails, then
/// the provider code is read from the legacy envelope, and the plain body gives the HTTP status as
/// message
#[test]
fn legacy_envelope_and_plain_body() {
    let legacy = scripted(vec![|| {
        let body = json!({ "object": "error", "message": "bad request", "type": "BadRequest", "code": 400 });
        reply(400, &[], &body.to_string())
    }]);
    let first = drain(&provider(&legacy, |_| {}));
    let error = provider_error(first.first().expect("an error part"));
    assert_eq!(error.status, 400);
    assert_eq!(error.provider_code.as_deref(), Some("BadRequest"));
    assert_eq!(error.message, "bad request");
    assert!(!error.retryable);

    let gateway = scripted(vec![|| reply(502, &[], "<html>Bad gateway</html>")]);
    let second = drain(&provider(&gateway, |config| config.max_retries = 0));
    let plain = provider_error(second.first().expect("an error part"));
    assert_eq!(plain.status, 502);
    assert_eq!(plain.message, "HTTP 502");
    assert!(plain.retryable);
    assert_eq!(plain.provider_code, None);
}

/// `deny_network` of `lugos_testing`, seen as the caller's transport: every request is refused
/// as a network error.
#[derive(Clone, Default)]
struct Offline(Arc<NetworkDenial>, Arc<Mutex<Vec<u64>>>);

impl HttpTransport for Offline {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let refused = self.0.fetch(lugos_testing::HttpRequest::new(&request.method, &request.url));
        async move {
            let response = refused.await?;
            Ok(response_of(response.status, response.headers, vec![response.body]))
        }
        .boxed()
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.1.lock().expect("unpoisoned").push(ms);
        async {}.boxed()
    }
}

/// given no fetch option and a network that refuses every connection, when a model call runs,
/// then the global fetch is read at each request, the network error is retried, and the error has
/// status 0
#[test]
fn network_errors_are_retried() {
    // Rust has no global fetch: the caller's transport is the network, here one that refuses.
    let offline = Offline(Arc::new(deny_network()), Arc::default());
    let provider = provider_with(Arc::new(offline.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        config.max_retries = 1;
        config.random = Some(Arc::new(|| 0.0));
    });

    let parts = drain(&provider);

    let targets: Vec<String> =
        offline.0.attempts().into_iter().map(|attempt| attempt.target).collect();
    assert_eq!(
        targets,
        [format!("{BASE_URL}/chat/completions"), format!("{BASE_URL}/chat/completions")]
    );
    assert_eq!(*offline.1.lock().expect("unpoisoned"), vec![500]);
    let error = provider_error(parts.first().expect("an error part"));
    assert_eq!(error.status, 0);
    assert!(error.retryable);
}
