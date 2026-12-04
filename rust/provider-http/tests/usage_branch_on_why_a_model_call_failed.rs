// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/branch-on-why-a-model-call-failed.test.ts
//!
//! User task: tell why a model call failed, and act on it. A `ProviderError` says whether the
//! context overflowed, a rate limit was hit, a quota is spent or the service is overloaded, with
//! `retryable` telling whether a later attempt may succeed.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{AgentOptions, BoxError, Budget, RunOptions, define_agent};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, JsonObject,
    ModelOptions, ProviderError, ProviderErrorCode,
};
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

/// A failure with `status`, the error envelope `{ error }` and `headers`.
fn failure(status: u16, error: Value, headers: &[(&str, &str)]) -> Answer {
    reply(status, headers, &json!({ "error": error }).to_string())
}

fn provider(endpoint: &Endpoint, edit: impl FnOnce(&mut HttpProviderConfig)) -> HttpProvider {
    provider_with(Arc::new(endpoint.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        edit(config);
    })
}

/// The provider error of the last part a chat model of `provider` streams for a question.
fn last_error(provider: &HttpProvider) -> ProviderError {
    let model = provider.chat("m", ModelOptions::default()).expect("a model");
    let parts = parts(&*model, ask("Hello?"));
    provider_error(parts.last().expect("a last part"))
}

/// given a spent quota, a rate limit and an overflowing prompt, when model calls run with
/// maxRetries 2, then each error has its own code, only the rate limit is retried, and an agent
/// run ends with the same code in run.error
#[test]
fn each_failure_has_its_code() {
    let quota = Endpoint::new(|_, _| {
        failure(
            429,
            json!({ "message": "You exceeded your current quota.", "code": "insufficient_quota" }),
            &[],
        )
    });
    let spent = last_error(&provider(&quota, |config| config.max_retries = 2));
    assert_eq!(spent.code, ProviderErrorCode::QuotaExceeded);
    assert!(!spent.retryable);
    assert_eq!(spent.status, 429);
    assert_eq!(quota.requests().len(), 1); // the user must act: retrying would not help

    let busy = Endpoint::new(|_, _| {
        failure(429, json!({ "message": "Slow down.", "code": "rate_limit_exceeded" }), &[])
    });
    let limited = last_error(&provider(&busy, |config| config.max_retries = 2));
    assert_eq!(limited.code, ProviderErrorCode::RateLimited);
    assert!(limited.retryable);
    assert_eq!(busy.requests().len(), 3);

    let long = Endpoint::new(|_, _| {
        failure(
            400,
            json!({ "message": "Too many tokens.", "code": "context_length_exceeded" }),
            &[],
        )
    });
    let model = provider(&long, |_| {}).chat("m", ModelOptions::default()).expect("a model");
    let mut options = AgentOptions::<()>::default();
    options.name = "assistant".to_owned();
    let agent = define_agent(model, Budget::new(2), options).expect("an agent");
    let run = agent.run("Summarise this very long document.", RunOptions::default());
    let result = block_on(run.expect("the run starts").result());
    // Branch on the code: here, shorten the history and run again.
    let error = result.error.expect("the run failed");
    assert_eq!(error.code.as_deref(), Some("context_overflow"));
}

/// given a server error sent with x-should-retry: false, and a ProviderError built by an
/// application with retryable: false, when they are read, then neither is retryable whatever the
/// status
#[test]
fn neither_is_retryable() {
    let last = Endpoint::new(|_, _| {
        failure(500, json!({ "message": "Do not retry." }), &[("x-should-retry", "false")])
    });
    let error = last_error(&provider(&last, |config| config.max_retries = 2));
    assert_eq!(error.code, ProviderErrorCode::ProviderError);
    assert_eq!(error.status, 500);
    assert!(!error.retryable);
    assert_eq!(last.requests().len(), 1);

    // A model port of the application's own can raise the same error, with its own decision.
    let mut own = ProviderError::new(ProviderErrorCode::Overloaded, 529, "Overloaded");
    assert!(own.retryable, "derived from the code before the application's decision");
    own.retryable = false;
    assert_eq!(own.code, ProviderErrorCode::Overloaded);
    assert!(!own.retryable);
}
