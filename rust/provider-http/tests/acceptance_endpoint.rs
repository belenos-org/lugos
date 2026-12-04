// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/endpoint.test.ts
//!
//! FR-EP1, FR-ID1, FR-ID2 and FR-PD3's chat and Open Responses halves (ADR 0012, sections 1, 3b
//! and 4): the base URL's query kept, the caller's `body` fields, the reserved fields refused,
//! and each format sending back only its own provider data. A recording transport answers from a
//! script and keeps each request.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ErrorCode, ModelPort, ModelRequest, ModelStreamPart};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, JsonObject,
    ModelOptions, ResponsesOptions, Supplied, http_provider, resolvable,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{ask, body_of, parts, response_of};

const CHAT_STREAM: &str = concat!(
    "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hi.\"},\"finish_reason\":null}]}\n\n",
    "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
    "data: [DONE]\n\n",
);
const RESPONSES_STREAM: &str = concat!(
    "data: {\"type\":\"response.output_text.delta\",\"output_index\":0,\"delta\":\"Hi.\"}\n\n",
    "data: {\"type\":\"response.completed\",\"response\":{\"output\":[]}}\n\n",
);

/// A transport that answers every request with a stream of its format and keeps what was sent.
#[derive(Clone, Default)]
struct Recording(Arc<Mutex<Vec<HttpRequest>>>);

impl Recording {
    fn sent(&self) -> Vec<HttpRequest> {
        self.0.lock().expect("unpoisoned").clone()
    }
}

impl HttpTransport for Recording {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let body = if request.url.contains("/responses") { RESPONSES_STREAM } else { CHAT_STREAM };
        self.0.lock().expect("unpoisoned").push(request);
        let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
        async move { Ok(response_of(200, headers, vec![body.as_bytes().to_vec()])) }.boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

/// The configuration of provider `p` at `https://h.example.invalid/v1` with the key `test-key`.
fn config(transport: &Recording) -> HttpProviderConfig {
    let mut config =
        HttpProviderConfig::new("https://h.example.invalid/v1", Arc::new(transport.clone()));
    config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
    config.name = "p".to_owned();
    config
}

fn provider(transport: &Recording, edit: impl FnOnce(&mut HttpProviderConfig)) -> HttpProvider {
    let mut config = config(transport);
    edit(&mut config);
    http_provider(config).expect("a valid configuration")
}

fn object(value: Value) -> JsonObject {
    value.as_object().cloned().expect("an object")
}

/// Model options whose body is resolved at every attempt.
fn body_callback(value: Value) -> ModelOptions {
    let mut options = ModelOptions::default();
    options.body = Some(Supplied::Resolve(resolvable(move || {
        let body = object(value.clone());
        async move { Ok(body) }
    })));
    options
}

fn responses_options(model: ModelOptions) -> ResponsesOptions {
    let mut options = ResponsesOptions::default();
    options.model = model;
    options
}

fn collect(model: &dyn ModelPort, request: ModelRequest) -> Vec<ModelStreamPart> {
    parts(model, request)
}

/// Whether `text` holds `word` between word boundaries, as the reference's `/\bword\b/`.
fn has_word(text: &str, word: &str) -> bool {
    text.split(|c: char| !(c.is_alphanumeric() || c == '_')).any(|each| each == word)
}

/// FR-EP1: given a baseURL with an api-version query, when a chat model call is made, then the
/// request URL is the path joined to the base path with the query kept; a baseURL with a fragment
/// throws LugosConfigError
#[test]
fn base_url_query() {
    let transport = Recording::default();
    let chat = provider(&transport, |config| {
        config.base_url = "https://h.example.invalid/x?api-version=2024-10-21".to_owned();
    });
    collect(chat.chat("m", ModelOptions::default()).expect("a model").as_ref(), ask("Hello?"));
    let urls: Vec<String> = transport.sent().into_iter().map(|request| request.url).collect();
    assert_eq!(urls, ["https://h.example.invalid/x/chat/completions?api-version=2024-10-21"]);
    for base_url in ["https://h.example.invalid/x#part", "https://h.example.invalid/x/?v=1#"] {
        let mut wrong = config(&transport);
        wrong.base_url = base_url.to_owned();
        let error = http_provider(wrong).expect_err("a fragment is refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
    }
}

/// FR-ID1: given body { safety_identifier: 'h1', metadata } on the provider and a body callback
/// giving safety_identifier 'h2' on the model, when a chat and an Open Responses model call are
/// made, then each body holds safety_identifier 'h2' and the metadata beside the fields the model
/// sets
#[test]
fn caller_body_fields() {
    let transport = Recording::default();
    let shared = provider(&transport, |config| {
        config.body = Some(Supplied::Value(object(
            json!({ "safety_identifier": "h1", "metadata": { "tenant": "t" } }),
        )));
    });
    let own = || body_callback(json!({ "safety_identifier": "h2" }));
    collect(shared.chat("m", own()).expect("a model").as_ref(), ask("Hello?"));
    collect(
        shared.responses("m", responses_options(own())).expect("a model").as_ref(),
        ask("Hello?"),
    );
    let sent = transport.sent();
    assert_eq!(sent.len(), 2);
    for request in &sent {
        let body = body_of(request);
        assert_eq!(body["model"], json!("m"));
        assert_eq!(body["stream"], json!(true));
        assert_eq!(body["safety_identifier"], json!("h2"));
        assert_eq!(body["metadata"], json!({ "tenant": "t" }));
    }
    assert!(body_of(&sent[0]).get("messages").is_some());
    assert_eq!(body_of(&sent[1])["store"], json!(false));
    assert!(body_of(&sent[1]).get("input").is_some());
}

/// FR-ID2: given a provider with a static body { model: 'other' }, and a model whose body callback
/// returns { stream: false }, when the first is built and the other makes a model call, then the
/// first throws LugosConfigError naming model; the call ends with one error part carrying a
/// LugosConfigError naming stream, requestSent false, and nothing is sent
#[test]
fn reserved_fields_refused() {
    let transport = Recording::default();
    let wrong = provider(&transport, |config| {
        config.body = Some(Supplied::Value(object(json!({ "model": "other" }))));
    });
    let chat = wrong.chat("m", ModelOptions::default()).err().expect("model is reserved");
    assert_eq!(chat.code, ErrorCode::ConfigInvalid);
    assert!(has_word(&chat.message, "model"), "{}", chat.message);
    let responses =
        wrong.responses("m", ResponsesOptions::default()).err().expect("model is reserved");
    assert!(has_word(&responses.message, "model"), "{}", responses.message);
    let mut store = ModelOptions::default();
    store.body = Some(Supplied::Value(object(json!({ "store": true }))));
    let stored = provider(&transport, |_| {})
        .responses("m", responses_options(store))
        .err()
        .expect("store is reserved");
    assert!(has_word(&stored.message, "store"), "{}", stored.message);

    let open = provider(&transport, |_| {});
    let models = [
        open.chat("m", body_callback(json!({ "stream": false }))).expect("a model"),
        open.responses("m", responses_options(body_callback(json!({ "stream": false }))))
            .expect("a model"),
    ];
    for model in models {
        let parts = collect(model.as_ref(), ask("Hello?"));
        assert_eq!(parts.len(), 1);
        let ModelStreamPart::Error { error, request_sent } = &parts[0] else {
            panic!("not an error part: {:?}", parts[0])
        };
        assert_eq!(*request_sent, Some(false));
        assert_eq!(error["name"], json!("LugosConfigError"));
        assert_eq!(error["code"], json!("config_invalid"));
        let message = error["message"].as_str().unwrap_or_default();
        assert!(has_word(message, "stream"), "{message}");
    }
    assert_eq!(transport.sent().len(), 0);
}

/// FR-PD3: given an assistant message with provider data from open-responses/p, messages/p and
/// other/p, then text and a tool call, when the chat and Open Responses models of provider p build
/// their body, then the Open Responses body holds only the open-responses/p item, not the
/// well-formed ones of open-responses/q and other/p, and the chat body none; the text and the tool
/// call are in both
#[test]
fn provider_data_back_to_its_own_format() {
    let reasoning = json!({
        "item": { "type": "reasoning", "summary": [], "encrypted_content": "enc-1" },
        "text": false,
        "calls": 0
    });
    let with_content = |content: &str| {
        let mut data = reasoning.clone();
        data["item"]["encrypted_content"] = json!(content);
        data
    };
    let mut history = ModelRequest::default();
    history.messages = serde_json::from_value(json!([
        { "role": "user", "content": [{ "type": "text", "text": "Weather?" }] },
        {
            "role": "assistant",
            "content": [
                { "type": "provider-data", "source": "open-responses/p", "data": reasoning },
                { "type": "provider-data", "source": "messages/p", "data": { "block": "thinking" } },
                { "type": "provider-data", "source": "other/p", "data": { "secret": "x" } },
                { "type": "provider-data", "source": "open-responses/q", "data": with_content("enc-q") },
                { "type": "provider-data", "source": "other/p", "data": with_content("enc-other") },
                { "type": "text", "text": "Checking." },
                { "type": "tool-call", "callId": "c1", "name": "get_weather", "input": "{\"city\":\"Paris\"}" }
            ]
        },
        {
            "role": "tool",
            "content": [
                { "type": "tool-result", "callId": "c1", "name": "get_weather", "kind": "value", "output": "sunny" }
            ]
        }
    ]))
    .expect("messages");
    let transport = Recording::default();
    let p = provider(&transport, |_| {});
    collect(p.chat("m", ModelOptions::default()).expect("a model").as_ref(), history.clone());
    collect(p.responses("m", ResponsesOptions::default()).expect("a model").as_ref(), history);
    let sent = transport.sent();
    assert_eq!(sent.len(), 2);
    let chat = String::from_utf8_lossy(&sent[0].body).into_owned();
    let responses = String::from_utf8_lossy(&sent[1].body).into_owned();
    assert!(!chat.contains("enc-1"));
    assert!(!chat.contains("thinking"));
    assert!(!chat.contains("secret"));
    assert!(chat.contains("Checking."));
    assert!(chat.contains("get_weather"));
    assert!(!responses.contains("thinking"));
    assert!(!responses.contains("secret"));
    assert_eq!(
        body_of(&sent[1])["input"],
        json!([
            { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "Weather?" }] },
            { "type": "reasoning", "summary": [], "encrypted_content": "enc-1" },
            { "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "Checking." }] },
            { "type": "function_call", "call_id": "c1", "name": "get_weather", "arguments": "{\"city\":\"Paris\"}" },
            { "type": "function_call_output", "call_id": "c1", "output": "sunny" }
        ])
    );
}
