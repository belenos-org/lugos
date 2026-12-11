// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/endpoints/redirects.test.ts
//!
//! FR-PMD20: the provider follows no redirect, so a 3xx cannot carry a model call's body and its
//! Authorization header to another origin, and a refused redirect fails as in the reference: one
//! request, `provider_error` with the 3xx status, never retried, whatever its body or headers say.
//! The transport answers every request with a 3xx and a `Location` on another origin; the `ureq`
//! transport follows none (`max_redirects(0)`), nor does this one. The reference's browser case
//! (an opaque redirect of status 0) has no counterpart in Rust, whose transports return the 3xx
//! itself (divergence D-53).

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{BoxError, EmbeddingRequest, ModelPort, ModelStreamPart, TranscriptionRequest};
use lugos_provider_http::{
    HttpProvider, HttpRequest, HttpResponse, HttpTransport, MessagesOptions, ProviderError,
    ProviderErrorCode, resolvable,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{BASE_URL, ask, header_of, parts, provider_error, provider_with, response_of};

const ELSEWHERE: &str = "https://elsewhere.example.invalid";

/// What the endpoint answers: a 3xx with this body and headers.
#[derive(Clone)]
struct Answer {
    status: u16,
    body: String,
    headers: Vec<(String, String)>,
}

/// A transport whose every answer is `answer` with a `Location` on `ELSEWHERE`, keeping the
/// requests it is sent.
#[derive(Clone)]
struct Redirecting {
    answer: Answer,
    sent: Arc<Mutex<Vec<HttpRequest>>>,
}

impl Redirecting {
    fn new(answer: Answer) -> Self {
        Self { answer, sent: Arc::default() }
    }

    fn sent(&self) -> Vec<HttpRequest> {
        self.sent.lock().expect("unpoisoned").clone()
    }
}

impl HttpTransport for Redirecting {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let path = request.url.strip_prefix(BASE_URL).unwrap_or_default().to_owned();
        self.sent.lock().expect("unpoisoned").push(request);
        let Answer { status, body, mut headers } = self.answer.clone();
        headers.push(("location".to_owned(), format!("{ELSEWHERE}/v1{path}")));
        async move { Ok(response_of(status, headers, vec![body.into_bytes()])) }.boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

#[derive(Clone, Copy, Debug)]
enum Kind {
    Chat,
    Responses,
    Messages,
    Embedding,
    Transcription,
}

const KINDS: [Kind; 5] =
    [Kind::Chat, Kind::Responses, Kind::Messages, Kind::Embedding, Kind::Transcription];

/// The error of one call of `kind`: an `error` part's, or the one the call returned.
fn call(kind: Kind, provider: &HttpProvider) -> Option<ProviderError> {
    let failed = |result: Result<(), BoxError>| {
        result.err().map(|error| *error.downcast::<ProviderError>().expect("a ProviderError"))
    };
    let streamed = |model: Arc<dyn ModelPort>| {
        let parts = parts(&*model, ask("Say hello."));
        parts
            .last()
            .filter(|part| matches!(part, ModelStreamPart::Error { .. }))
            .map(provider_error)
    };
    match kind {
        Kind::Chat => streamed(provider.chat("m", Default::default()).expect("a model")),
        Kind::Responses => streamed(provider.responses("m", Default::default()).expect("a model")),
        Kind::Messages => {
            let mut options = MessagesOptions::default();
            options.max_tokens = 64;
            streamed(provider.messages("m", options).expect("a model"))
        }
        Kind::Embedding => {
            let model = provider.embedding("m", Default::default()).expect("a model");
            let mut request = EmbeddingRequest::default();
            request.values = vec!["a".to_owned()];
            failed(block_on(model.embed(request)).map(drop))
        }
        Kind::Transcription => {
            let model = provider.transcription("m", Default::default()).expect("a model");
            let mut request = TranscriptionRequest::default();
            request.audio = vec![1];
            request.media_type = "audio/wav".to_owned();
            failed(block_on(model.transcribe(request)).map(drop))
        }
    }
}

/// Calls `kind` with `max_retries` 1 against an endpoint answering `answer`, checks that one
/// request was sent, with the key, and none to the other origin, and returns the failure.
fn refused(kind: Kind, label: &str, answer: Answer) -> Option<ProviderError> {
    let case = format!("{kind:?}, {}, {label}", answer.status);
    let transport = Redirecting::new(answer);
    let provider = provider_with(Arc::new(transport.clone()), |config| {
        config.max_retries = 1;
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
    });
    let error = call(kind, &provider);
    let sent = transport.sent();
    let elsewhere: Vec<_> = sent.iter().filter(|r| r.url.starts_with(ELSEWHERE)).collect();
    assert!(elsewhere.is_empty(), "{case}: {elsewhere:?}");
    assert_eq!(sent.len(), 1, "{case}: the number of requests sent");
    assert_eq!(header_of(&sent[0], "authorization").as_deref(), Some("Bearer test-key"));
    assert!(sent[0].url.starts_with(&format!("{BASE_URL}/")), "{}", sent[0].url);
    error
}

/// FR-PMD20: given the provider’s $kind model, whose endpoint answers $status with $label
/// (x-should-retry: true where it has one) and a Location on another origin, with maxRetries 1,
/// when it is called, then one request is sent with redirect: manual, none reaches that origin,
/// and the call fails with a ProviderError provider_error of that status, not retryable
#[test]
fn redirects_refused() {
    // A 3xx body and headers that would make any other failure a retried rate limit.
    let rate_limited = json!({
        "error": { "message": "Slow down", "type": "rate_limit_error", "code": "rate_limit_exceeded" },
    })
    .to_string();
    let rate_limited_headers =
        [("content-type", "application/json"), ("x-should-retry", "true"), ("retry-after", "0")]
            .map(|(name, value)| (name.to_owned(), value.to_owned()));
    for kind in KINDS {
        for status in [301, 302, 303, 307, 308] {
            let answers = [
                ("an empty body", Answer { status, body: String::new(), headers: Vec::new() }),
                (
                    "a rate-limit body",
                    Answer {
                        status,
                        body: rate_limited.clone(),
                        headers: rate_limited_headers.to_vec(),
                    },
                ),
            ];
            for (label, answer) in answers {
                let error = refused(kind, label, answer).expect("the call fails");
                assert_eq!(
                    (error.code, error.status, error.retryable),
                    (ProviderErrorCode::ProviderError, status, false),
                    "{kind:?}, {status}, {label}"
                );
                assert_eq!(
                    error.message,
                    format!("Redirect refused: HTTP {status}"),
                    "{kind:?}, {status}, {label}"
                );
            }
        }
    }
}
