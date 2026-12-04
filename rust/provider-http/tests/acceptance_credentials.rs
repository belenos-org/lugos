// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/endpoints/credentials.test.ts
//!
//! FR-EP2 (ADR 0012, sections 4 and 6): one recording transport behind providers that
//! authenticate by a header of their own, by a key callback across a retry, by nothing at all, and
//! by a signing transport that sees the final body, provider data and the caller's `body` fields
//! included. The signature is a 64-bit FNV-1a digest of the body, standing for the reference's
//! SHA-256, which no approved crate provides: what is checked is that the signer sees the bytes
//! that are sent.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ModelPort, ModelRequest, ModelStreamPart};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, ModelOptions,
    ResponsesOptions, Supplied, http_provider, resolvable,
};
use serde_json::json;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use support::{body_of, header_of, parts, response_of};

const CHAT_STREAM: &str = concat!(
    "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hi.\"},\"finish_reason\":null}]}\n\n",
    "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
    "data: [DONE]\n\n",
);
const RESPONSES_STREAM: &str = concat!(
    "data: {\"type\":\"response.output_text.delta\",\"output_index\":0,\"delta\":\"Hi.\"}\n\n",
    "data: {\"type\":\"response.completed\",\"response\":{\"output\":[]}}\n\n",
);

/// A transport that answers with the next scripted status, 200 once the script is spent.
#[derive(Clone)]
struct Recording {
    statuses: Arc<Mutex<VecDeque<u16>>>,
    sent: Arc<Mutex<Vec<HttpRequest>>>,
}

impl Recording {
    fn new(statuses: &[u16]) -> Self {
        Self {
            statuses: Arc::new(Mutex::new(statuses.iter().copied().collect())),
            sent: Arc::default(),
        }
    }

    fn sent(&self) -> Vec<HttpRequest> {
        self.sent.lock().expect("unpoisoned").clone()
    }
}

impl HttpTransport for Recording {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let status = self.statuses.lock().expect("unpoisoned").pop_front().unwrap_or(200);
        let body = if request.url.contains("/responses") { RESPONSES_STREAM } else { CHAT_STREAM };
        self.sent.lock().expect("unpoisoned").push(request);
        let response = if status == 200 {
            let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
            response_of(200, headers, vec![body.as_bytes().to_vec()])
        } else {
            response_of(status, Vec::new(), vec![b"{}".to_vec()])
        };
        async move { Ok(response) }.boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

/// A 64-bit FNV-1a digest, in hexadecimal.
fn digest(bytes: &[u8]) -> String {
    let hash = bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{hash:016x}")
}

/// A transport that signs the body it is given, then passes the request on to `next`.
struct Signing {
    next: Recording,
    seen: Arc<Mutex<Vec<Vec<u8>>>>,
}

impl HttpTransport for Signing {
    fn send(&self, mut request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.seen.lock().expect("unpoisoned").push(request.body.clone());
        request.headers.push(("x-body-sha256".to_owned(), digest(&request.body)));
        self.next.send(request)
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.next.sleep(ms)
    }
}

fn provider(
    transport: Arc<dyn HttpTransport>,
    edit: impl FnOnce(&mut HttpProviderConfig),
) -> HttpProvider {
    let mut config = HttpProviderConfig::new("https://h.example.invalid/v1", transport);
    config.name = "p".to_owned();
    edit(&mut config);
    http_provider(config).expect("a valid configuration")
}

fn request(messages: serde_json::Value) -> ModelRequest {
    let mut request = ModelRequest::default();
    request.messages = serde_json::from_value(messages).expect("messages");
    request
}

fn hello() -> ModelRequest {
    request(json!([{ "role": "user", "content": [{ "type": "text", "text": "Hello?" }] }]))
}

fn end_of(model: &Arc<dyn ModelPort>, request: ModelRequest) -> &'static str {
    match parts(model.as_ref(), request).last() {
        Some(ModelStreamPart::Finish { .. }) => "finish",
        Some(ModelStreamPart::Error { .. }) => "error",
        Some(_) => "other",
        None => "none",
    }
}

/// FR-EP2: given a recording fetch and providers with headers { 'api-key': 'k' } and no apiKey,
/// with an apiKey callback giving t1 then t2 across a 503 and a retry, with no credential, and
/// with a signing fetch, when each makes one model call, then the first request has api-key and no
/// authorization, the retry carries Bearer t2, the third has no authorization, and the signing
/// fetch sees the body that is sent, provider data and body fields included
#[test]
fn endpoint_whatever_its_credentials() {
    let recording = Recording::new(&[200, 503]);
    let keys = Arc::new(Mutex::new(VecDeque::from(["t1", "t2"])));
    let keyed = provider(Arc::new(recording.clone()), |config| {
        config.headers = Some(Supplied::Value(vec![("api-key".to_owned(), "k".to_owned())]));
    });
    let rotating = provider(Arc::new(recording.clone()), |config| {
        config.api_key = Some(resolvable(move || {
            let key = keys.lock().expect("unpoisoned").pop_front().unwrap_or("none");
            async move { Ok(key.to_owned()) }
        }));
    });
    let open = provider(Arc::new(recording.clone()), |_| {});
    let seen = Arc::new(Mutex::new(Vec::new()));
    let signer = Signing { next: recording.clone(), seen: Arc::clone(&seen) };
    let signed = provider(Arc::new(signer), |_| {});

    let chat =
        |provider: &HttpProvider| provider.chat("m", ModelOptions::default()).expect("a model");
    let ends = [
        end_of(&chat(&keyed), hello()),
        end_of(&chat(&rotating), hello()),
        end_of(&chat(&open), hello()),
    ];
    assert_eq!(ends, ["finish", "finish", "finish"]);
    let sent = recording.sent();
    assert_eq!(sent.len(), 4);
    let (first, attempt, retry, third) = (&sent[0], &sent[1], &sent[2], &sent[3]);
    assert_eq!(header_of(first, "api-key").as_deref(), Some("k"));
    assert_eq!(header_of(first, "authorization"), None);
    assert_eq!(header_of(attempt, "authorization").as_deref(), Some("Bearer t1"));
    assert_eq!(header_of(retry, "authorization").as_deref(), Some("Bearer t2"));
    assert_eq!(header_of(retry, "api-key"), None);
    assert_eq!(header_of(third, "authorization"), None);
    assert_eq!(header_of(third, "api-key"), None);

    // The signing transport: an Open Responses model call that sends provider data back.
    let reasoning = json!({
        "item": { "type": "reasoning", "summary": [], "encrypted_content": "enc-1" },
        "text": false,
        "calls": 0
    });
    let history = request(json!([
        { "role": "user", "content": [{ "type": "text", "text": "Weather?" }] },
        {
            "role": "assistant",
            "content": [
                { "type": "provider-data", "source": "open-responses/p", "data": reasoning },
                { "type": "text", "text": "Sunny." }
            ]
        },
        { "role": "user", "content": [{ "type": "text", "text": "And tomorrow?" }] }
    ]));
    let mut options = ResponsesOptions::default();
    options.model.body = Some(Supplied::Value(
        json!({ "safety_identifier": "s-1" }).as_object().cloned().expect("an object"),
    ));
    let model = signed.responses("m", options).expect("a model");
    assert_eq!(end_of(&model, history), "finish");

    let sent = recording.sent();
    assert_eq!(sent.len(), 5);
    let received = &sent[4];
    assert_eq!(*seen.lock().expect("unpoisoned"), vec![received.body.clone()]);
    assert_eq!(header_of(received, "x-body-sha256"), Some(digest(&received.body)));
    let body = body_of(received);
    assert_eq!(body["model"], json!("m"));
    assert_eq!(body["stream"], json!(true));
    assert_eq!(body["safety_identifier"], json!("s-1"));
    let input = body["input"].as_array().cloned().unwrap_or_default();
    assert!(
        input
            .contains(&json!({ "type": "reasoning", "summary": [], "encrypted_content": "enc-1" }))
    );
    assert_eq!(header_of(received, "authorization"), None);
}
