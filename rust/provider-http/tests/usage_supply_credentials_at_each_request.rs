// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/supply-credentials-at-each-request.test.ts
//!
//! User task: give the endpoint its credentials: an application key, a short-lived token, another
//! header scheme, or none. Credentials are callbacks or static headers the caller supplies,
//! resolved before every attempt, retries included. A credential that cannot be resolved fails
//! the model call with `credentials_unavailable`, sends nothing and is not retried.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AgentEvent, AgentOptions, BoxError, Budget, ModelStreamPart, RunOptions,
    RunResult, StopReason, Usage, define_agent,
};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, JsonObject,
    ModelOptions, ProviderErrorCode, Resolvable, Supplied, resolvable,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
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

/// An endpoint that answers `statuses` in turn (200 streams a reply, then 200 for the rest) and
/// keeps each request.
fn endpoint(statuses: &'static [u16]) -> Endpoint {
    Endpoint::new(move |_, index| match statuses.get(index).copied().unwrap_or(200) {
        200 => {
            let chunk = json!({ "choices": [{ "index": 0, "delta": { "content": "Hi" }, "finish_reason": "stop" }] });
            reply(
                200,
                &[("content-type", "text/event-stream")],
                &format!("data: {chunk}\n\ndata: [DONE]\n\n"),
            )
        }
        status => reply(status, &[], r#"{"error":{"message":"busy"}}"#),
    })
}

fn provider(endpoint: &Endpoint, edit: impl FnOnce(&mut HttpProviderConfig)) -> HttpProvider {
    provider_with(Arc::new(endpoint.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        edit(config);
    })
}

fn drain(provider: &HttpProvider, options: ModelOptions) -> Vec<ModelStreamPart> {
    parts(&*provider.chat("m", options).expect("a model"), ask("Say hello."))
}

/// Every value a request has for the header `name`, compared without case.
fn values(request: &HttpRequest, name: &str) -> Vec<String> {
    let named = request.headers.iter().filter(|(key, _)| key.eq_ignore_ascii_case(name));
    named.map(|(_, value)| value.clone()).collect()
}

fn key(text: &'static str) -> Resolvable<String> {
    resolvable(move || async move { Ok(text.to_owned()) })
}

/// given an asynchronous apiKey that returns a fresh token each time, when a model call is
/// retried after a 503, then each attempt carries its own token as a bearer token and the callback
/// gets the request signal
#[test]
fn a_fresh_token_at_each_attempt() {
    let tokens = Arc::new(Mutex::new(vec!["token-1", "token-2"]));
    // Your token endpoint, called at each attempt; caching it is up to you.
    let fresh_token = resolvable(move || {
        let mut tokens = tokens.lock().expect("unpoisoned");
        let token = if tokens.is_empty() { "none" } else { tokens.remove(0) };
        async move { Ok(token.to_owned()) }
    });
    let endpoint = endpoint(&[503, 200]);
    let provider = provider(&endpoint, |config| config.api_key = Some(fresh_token));

    drain(&provider, ModelOptions::default());

    let sent: Vec<Vec<String>> =
        endpoint.requests().iter().map(|request| values(request, "authorization")).collect();
    assert_eq!(sent, [vec!["Bearer token-1".to_owned()], vec!["Bearer token-2".to_owned()]]);
    // The callback gets no signal in Rust: dropping the model call drops its future (D-3).
}

/// given credentials on the provider and on a model, when a model call runs, then headers merge
/// whatever their case in the order provider apiKey, provider headers, model apiKey, model
/// headers, and content-type and accept stay the adapter’s
#[test]
fn credentials_merge_in_order() {
    let first_request = |model: ModelOptions| -> HttpRequest {
        let endpoint = endpoint(&[]);
        let provider = provider(&endpoint, |config| {
            config.api_key = Some(key("application"));
            config.headers = Some(Supplied::Value(vec![
                ("Authorization".to_owned(), "Token gateway".to_owned()),
                ("X-Tenant".to_owned(), "shop".to_owned()),
                ("accept".to_owned(), "text/html".to_owned()),
            ]));
        });
        drain(&provider, model);
        endpoint.requests().into_iter().next().expect("a request")
    };

    let provider_only = first_request(ModelOptions::default());
    assert_eq!(values(&provider_only, "authorization"), ["Token gateway"]);
    assert_eq!(values(&provider_only, "x-tenant"), ["shop"]);
    assert_eq!(values(&provider_only, "accept"), ["text/event-stream"]);

    let mut personal = ModelOptions::default();
    personal.api_key = Some(key("personal"));
    assert_eq!(values(&first_request(personal), "authorization"), ["Bearer personal"]);

    let mut overriding = ModelOptions::default();
    overriding.api_key = Some(key("personal"));
    overriding.headers = Some(Supplied::Resolve(resolvable(|| async {
        Ok(vec![
            ("authorization".to_owned(), "Token signed".to_owned()),
            ("x-tenant".to_owned(), "desk".to_owned()),
            ("Content-Type".to_owned(), "text/plain".to_owned()),
        ])
    })));
    let overridden = first_request(overriding);
    assert_eq!(values(&overridden, "authorization"), ["Token signed"]);
    assert_eq!(values(&overridden, "x-tenant"), ["desk"]);
    assert_eq!(values(&overridden, "content-type"), ["application/json"]);
}

/// given an api-key header scheme and a local server with no key, when a model call runs, then the
/// first sends its header without Authorization and the second sends no credential at all
#[test]
fn header_scheme_and_no_credential() {
    let scheme = endpoint(&[]);
    let headers = Supplied::Resolve(resolvable(|| async {
        Ok(vec![("api-key".to_owned(), "header-key".to_owned())])
    }));
    drain(&provider(&scheme, |config| config.headers = Some(headers)), ModelOptions::default());
    let sent = scheme.requests().into_iter().next().expect("a request");
    assert_eq!(values(&sent, "api-key"), ["header-key"]);
    assert_eq!(values(&sent, "authorization"), Vec::<String>::new());

    let local = endpoint(&[]);
    let provider =
        provider(&local, |config| config.base_url = "http://localhost:8080/v1".to_owned());
    drain(&provider, ModelOptions::default());
    let sent = local.requests().into_iter().next().expect("a request");
    assert_eq!(values(&sent, "authorization"), Vec::<String>::new());
}

/// given an apiKey that throws, rejects or returns an empty string, when an agent runs, then
/// nothing is sent or retried, the run ends with run.error of code credentials_unavailable and no
/// usage is charged
#[test]
fn unusable_keys() {
    let unusable: [Resolvable<String>; 3] = [
        Arc::new(|| future::ready(Err::<String, BoxError>("vault sealed".into())).boxed()),
        resolvable(|| async { Err::<String, BoxError>("token endpoint down".into()) }),
        key(""),
    ];
    for api_key in unusable {
        let endpoint = endpoint(&[]);
        let model = provider(&endpoint, |config| config.api_key = Some(api_key))
            .chat("m", ModelOptions::default())
            .expect("a model");
        let mut options = AgentOptions::<()>::default();
        options.name = "assistant".to_owned();
        let agent = define_agent(model, Budget::new(2), options).expect("an agent");
        let run = agent.run("Say hello.", RunOptions::default()).expect("the run starts");
        let events: Vec<AgentEvent> = block_on(run.collect());
        let result = RunResult::from_events(&events);

        assert!(endpoint.requests().is_empty());
        assert_eq!(endpoint.sleeps(), Vec::<u64>::new());
        let last = json!(events.last().expect("a last event"));
        assert_eq!(last["type"], json!("run.error"));
        assert_eq!(last["error"]["code"], json!("credentials_unavailable"));
        assert_eq!(result.usage, Usage::default());
    }

    // Streamed directly, the model call yields one error part, marked as never sent.
    let endpoint = endpoint(&[]);
    let parts = drain(
        &provider(&endpoint, |config| config.api_key = Some(key(""))),
        ModelOptions::default(),
    );
    let part = parts.first().expect("an error part");
    assert!(matches!(part, ModelStreamPart::Error { request_sent: Some(false), .. }), "{part:?}");
    let error = provider_error(part);
    assert_eq!(error.status, 0);
    assert!(!error.retryable);
    // `code` tells the two failures apart: `ProviderError` or `CredentialsUnavailable`.
    assert_eq!(error.code, ProviderErrorCode::CredentialsUnavailable);
}

/// given a headers callback that fails or returns values that are not headers, when a model call
/// runs, then the error message holds no header value and keeps the original error as cause
#[test]
fn failing_headers_callback() {
    let failing: [Resolvable<Vec<(String, String)>>; 2] = [
        resolvable(|| async {
            Ok(vec![("x-tenant".to_owned(), "secret-value\nwith a line break".to_owned())])
        }),
        resolvable(|| async {
            Err::<Vec<(String, String)>, BoxError>("secret-value is gone".into())
        }),
    ];
    // A header value that is not a string, or headers that are not a list of pairs, do not
    // compile in Rust.
    for headers in failing {
        let endpoint = endpoint(&[]);
        let provider =
            provider(&endpoint, |config| config.headers = Some(Supplied::Resolve(headers)));
        let parts = drain(&provider, ModelOptions::default());
        let error = provider_error(parts.first().expect("an error part"));
        assert_eq!(error.code, ProviderErrorCode::CredentialsUnavailable);
        assert!(!error.message.contains("secret-value"), "{}", error.message);
        // The cause is not part of the error part's JSON form, which the stream carries.
        assert!(endpoint.requests().is_empty());
    }
}

/// given a key that disappears between a 503 and its retry, when the model call runs, then it
/// stops at once with credentials_unavailable, marked as sent because the first attempt was
#[test]
fn a_key_that_disappears() {
    let reads = Arc::new(AtomicUsize::new(0));
    let endpoint = endpoint(&[503, 200]);
    let provider = provider(&endpoint, |config| {
        config.api_key = Some(resolvable(move || {
            let read = reads.fetch_add(1, Ordering::SeqCst) + 1;
            async move { Ok(if read == 1 { "first" } else { "" }.to_owned()) }
        }));
    });

    let parts = drain(&provider, ModelOptions::default());

    assert_eq!(endpoint.requests().len(), 1);
    assert_eq!(parts.len(), 1);
    assert!(
        matches!(parts[0], ModelStreamPart::Error { request_sent: Some(true), .. }),
        "{parts:?}"
    );
    let error = provider_error(&parts[0]);
    assert_eq!(error.code, ProviderErrorCode::CredentialsUnavailable);
    assert!(!error.retryable);
}

/// given an apiKey still pending, when the request signal aborts, then the model call rejects with
/// the reason at once and sends nothing
#[test]
fn a_pending_key_and_an_abort() {
    // In Rust the model call is dropped (D-3); through an agent, the run ends `aborted` at once.
    let controller = AbortController::new();
    let aborting = controller.clone();
    let endpoint = endpoint(&[]);
    let pending: Resolvable<String> = Arc::new(move || {
        aborting.abort();
        future::pending().boxed() // a token endpoint that never answers
    });
    let model = provider(&endpoint, |config| config.api_key = Some(pending))
        .chat("m", ModelOptions::default())
        .expect("a model");
    let mut options = AgentOptions::<()>::default();
    options.name = "assistant".to_owned();
    let agent = define_agent(model, Budget::new(2), options).expect("an agent");
    let mut run_options = RunOptions::default();
    run_options.signal = Some(controller.signal());

    let result = block_on(agent.run("Say hello.", run_options).expect("the run starts").result());

    assert_eq!(result.stop_reason, Some(StopReason::Aborted));
    assert!(endpoint.requests().is_empty());
}
