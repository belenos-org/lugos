// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/add-body-fields-to-model-calls.test.ts
//!
//! User task: add fields of your own to the body of every model call. The `body` option, on the
//! provider and per model, is an object or a callback resolved at every attempt; the model's
//! fields win, shallowly. Fields the model sets itself are reserved and refused.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ErrorCode, ModelPort, ModelRequest, ModelStreamPart, ResponseFormat};
use lugos_provider_http::{
    BodyOption, HttpProvider, HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport,
    JsonObject, MessagesOptions, ModelOptions, ProviderErrorCode, ResponsesOptions, Supplied,
    resolvable,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{Answer, ask, body_of, parts, provider_error, provider_with, reply, response_of};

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

/// An endpoint for the three wire formats that finishes every reply at once and keeps each body;
/// the requests at the indexes of `failing` get a 503.
fn endpoint(failing: &'static [usize]) -> Endpoint {
    Endpoint::new(move |request, index| {
        if failing.contains(&index) {
            return reply(503, &[], "busy");
        }
        let path = request.url.split('?').next().unwrap_or_default();
        if path.ends_with("/responses") {
            sse(&[json!({ "type": "response.completed", "response": { "output": [] } })])
        } else if path.ends_with("/messages") {
            sse(&[
                json!({ "type": "message_delta", "delta": { "stop_reason": "end_turn" }, "usage": { "output_tokens": 1 } }),
                json!({ "type": "message_stop" }),
            ])
        } else {
            sse(&[json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })])
        }
    })
}

fn provider(endpoint: &Endpoint, edit: impl FnOnce(&mut HttpProviderConfig)) -> HttpProvider {
    provider_with(Arc::new(endpoint.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        edit(config);
    })
}

fn with_body(body: BodyOption) -> ModelOptions {
    let mut options = ModelOptions::default();
    options.body = Some(body);
    options
}

fn responses_with(body: BodyOption) -> ResponsesOptions {
    let mut options = ResponsesOptions::default();
    options.model.body = Some(body);
    options
}

fn messages_with(max_tokens: u64, body: BodyOption) -> MessagesOptions {
    let mut options = MessagesOptions::default();
    options.max_tokens = max_tokens;
    options.model.body = Some(body);
    options
}

fn bodies(endpoint: &Endpoint) -> Vec<Value> {
    endpoint.requests().iter().map(body_of).collect()
}

fn drain(model: &dyn ModelPort) -> Vec<ModelStreamPart> {
    parts(model, ask("Hi"))
}

/// given body fields on the provider and a body callback on the model, when chat, Open Responses
/// and Messages model calls run, then each body holds both, the model’s fields win shallowly, and
/// the callback is read at every attempt
#[test]
fn body_fields_on_provider_and_model() {
    let endpoint = endpoint(&[0]);
    let provider = provider(&endpoint, |config| {
        config.body = Some(Supplied::Value(object(json!({
            "safety_identifier": "application",
            "metadata": { "app": "desk", "team": "support" },
        }))));
    });
    let reads = Arc::new(AtomicUsize::new(0));
    let counted = reads.clone();
    let per_model: BodyOption = Supplied::Resolve(resolvable(move || {
        let read = counted.fetch_add(1, Ordering::SeqCst) + 1;
        async move {
            Ok(object(json!({
                "safety_identifier": format!("hashed-user-{read}"),
                "metadata": { "app": "desk-v2" },
            })))
        }
    }));

    drain(&*provider.chat("m", with_body(per_model.clone())).expect("a model")); // a 503, then a retry
    drain(&*provider.responses("m", responses_with(per_model.clone())).expect("a model"));
    drain(&*provider.messages("m", messages_with(100, per_model)).expect("a model"));

    assert_eq!(reads.load(Ordering::SeqCst), 4);
    let sent = bodies(&endpoint);
    let fields: Vec<(Value, Value)> = sent
        .iter()
        .map(|body| (body["safety_identifier"].clone(), body["metadata"].clone()))
        .collect();
    assert_eq!(
        fields,
        (1..=4)
            .map(|read| (json!(format!("hashed-user-{read}")), json!({ "app": "desk-v2" })))
            .collect::<Vec<_>>()
    );
    assert_eq!(sent[0]["model"], json!("m"));
    assert_eq!(sent[0]["stream"], json!(true));
}

/// given a body callback that throws, when a model call runs, then it fails with
/// credentials_unavailable and sends nothing
#[test]
fn body_callback_that_throws() {
    let endpoint = endpoint(&[]);
    let failing: BodyOption = Supplied::Resolve(resolvable(|| async {
        Err::<JsonObject, BoxError>("identity service down".into())
    }));
    let model = provider(&endpoint, |_| {}).chat("m", with_body(failing)).expect("a model");

    let parts = drain(&*model);

    let part = parts.first().expect("an error part");
    assert!(matches!(part, ModelStreamPart::Error { request_sent: Some(false), .. }), "{part:?}");
    let error = provider_error(part);
    assert_eq!(error.code, ProviderErrorCode::CredentialsUnavailable);
    assert!(!error.retryable);
    assert!(endpoint.requests().is_empty());
}

/// given a static body that sets a field the model sets itself, when the model is built, then it
/// throws LugosConfigError naming the field; a callback returning one ends the model call with an
/// error part naming the field, nothing sent
#[test]
fn reserved_body_fields_are_refused() {
    let endpoint = endpoint(&[]);
    let static_body = |value: Value| Supplied::Value(object(value));
    let chat =
        provider(&endpoint, |config| config.body = Some(static_body(json!({ "model": "other" }))))
            .chat("m", ModelOptions::default());
    let error = chat.err().expect("the reserved model field is refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert!(
        error.message.split(|c: char| !c.is_alphanumeric() && c != '_').any(|word| word == "model"),
        "{}",
        error.message
    );
    let responses = provider(&endpoint, |_| {})
        .responses("m", responses_with(static_body(json!({ "store": true }))));
    assert_eq!(responses.err().expect("store is reserved").code, ErrorCode::ConfigInvalid);
    let messages = provider(&endpoint, |_| {})
        .messages("m", messages_with(10, static_body(json!({ "top_k": 5 }))));
    assert_eq!(messages.err().expect("top_k is reserved").code, ErrorCode::ConfigInvalid);
    // A body that is not an object does not compile in Rust: `Supplied<JsonObject>`.

    let callback: BodyOption =
        Supplied::Resolve(resolvable(|| async { Ok(object(json!({ "stream": false }))) }));
    let model = provider(&endpoint, |_| {}).chat("m", with_body(callback)).expect("a model");
    let parts = drain(&*model);
    let part = parts.first().expect("an error part");
    let ModelStreamPart::Error { error, request_sent } = part else { panic!("{part:?}") };
    assert_eq!(*request_sent, Some(false));
    assert_eq!(error["name"], json!("LugosConfigError"));
    assert!(error["message"].as_str().expect("a message").contains("stream"), "{error}");
    assert!(endpoint.requests().is_empty());
}

/// given a field reserved by one wire format only, when the other format sends it, then it goes
/// through
#[test]
fn field_reserved_by_one_format_only() {
    let endpoint = endpoint(&[]);
    let provider = provider(&endpoint, |_| {});
    let body = |value: Value| Supplied::Value(object(value));

    drain(&*provider.chat("m", with_body(body(json!({ "store": true })))).expect("a model"));
    drain(
        &*provider
            .responses(
                "m",
                responses_with(body(json!({ "stream_options": { "include_obfuscation": false } }))),
            )
            .expect("a model"),
    );
    drain(
        &*provider
            .messages(
                "m",
                messages_with(10, body(json!({ "metadata": { "user_id": "hashed-user" } }))),
            )
            .expect("a model"),
    );

    let sent = bodies(&endpoint);
    assert_eq!(sent.len(), 3);
    assert_eq!(sent[0]["store"], json!(true));
    assert_eq!(sent[1]["stream_options"], json!({ "include_obfuscation": false }));
    assert_eq!(sent[2]["metadata"], json!({ "user_id": "hashed-user" }));
}

/// given a Messages model with body output_config effort, when a model call asks for a JSON
/// response, then the effort is kept and lugos adds the format; a body setting
/// output_config.format is refused
#[test]
fn messages_output_config_effort() {
    let endpoint = endpoint(&[]);
    let schema = json!({ "type": "object" });
    let model = provider(&endpoint, |_| {})
        .messages(
            "m",
            messages_with(
                100,
                Supplied::Value(object(json!({ "output_config": { "effort": "high" } }))),
            ),
        )
        .expect("a model");

    let mut json_request: ModelRequest = ask("Hi");
    json_request.response_format = ResponseFormat::Json { schema: object(schema.clone()) };
    parts(&*model, json_request);
    drain(&*model);

    let configs: Vec<Value> =
        bodies(&endpoint).iter().map(|body| body["output_config"].clone()).collect();
    assert_eq!(
        configs,
        vec![
            json!({ "effort": "high", "format": { "type": "json_schema", "schema": schema } }),
            json!({ "effort": "high" }),
        ]
    );
    let refused = provider(&endpoint, |_| {}).messages(
        "m",
        messages_with(
            100,
            Supplied::Value(object(json!({ "output_config": { "format": { "type": "json_schema", "schema": schema } } }))),
        ),
    );
    assert_eq!(
        refused.err().expect("output_config.format is reserved").code,
        ErrorCode::ConfigInvalid
    );
}
