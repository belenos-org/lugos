// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-RPP4 from the core's side: the HTTP transport port lives in `lugos-core` (ADR 0027, §2), so
//! a caller's transport implements `lugos_core::HttpTransport` without naming the provider crate,
//! and `lugos-provider-http` re-exports the same items (its `unit_transport_path.rs`).

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::stream::{self, StreamExt};
use lugos_core::{BoxError, HttpBody, HttpRequest, HttpResponse, HttpTransport};
use std::sync::{Arc, Mutex};

/// A transport that answers every request with a two-chunk body and records what it is sent.
#[derive(Default)]
struct Recording {
    requests: Mutex<Vec<HttpRequest>>,
    sleeps: Mutex<Vec<u64>>,
}

impl HttpTransport for Recording {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.requests.lock().expect("unpoisoned").push(request);
        let chunks = vec![Ok::<_, BoxError>(b"hel".to_vec()), Ok(b"lo".to_vec())];
        let body: HttpBody = stream::iter(chunks).boxed();
        let headers = vec![("content-type".to_owned(), "text/plain".to_owned())];
        async move { Ok(HttpResponse { status: 200, headers, body }) }.boxed()
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.sleeps.lock().expect("unpoisoned").push(ms);
        async {}.boxed()
    }
}

fn assert_send<T: Send>(value: T) -> T {
    value
}

/// FR-RPP4: given a transport implementing `lugos_core::HttpTransport`, when it is used as an
/// `Arc<dyn lugos_core::HttpTransport>`, then its `Send` futures send the request, the body is read
/// chunk by chunk, `sleep` waits, and a response's `Debug` shows its status and headers, not its
/// body.
#[test]
fn fr_rpp4_a_core_transport_sends_reads_and_sleeps() {
    let recording = Arc::new(Recording::default());
    let transport: Arc<dyn HttpTransport> = recording.clone();
    let mut request = HttpRequest::default();
    let empty = (request.method.is_empty(), request.url.is_empty(), request.headers.is_empty());
    assert_eq!((empty, request.body.is_empty()), ((true, true, true), true));
    request.method = "POST".to_owned();
    request.url = "https://api.example.invalid/v1/chat/completions".to_owned();
    request.headers = vec![("content-type".to_owned(), "application/json".to_owned())];
    request.body = b"{}".to_vec();

    let response = block_on(assert_send(transport.send(request.clone()))).expect("a response");
    assert_eq!(
        format!("{response:?}"),
        r#"HttpResponse { status: 200, headers: [("content-type", "text/plain")], .. }"#
    );
    let chunks: Vec<Vec<u8>> =
        block_on(response.body.map(|chunk| chunk.expect("a chunk")).collect());
    assert_eq!(chunks, vec![b"hel".to_vec(), b"lo".to_vec()]);
    block_on(assert_send(transport.sleep(250)));

    assert_eq!(*recording.requests.lock().expect("unpoisoned"), vec![request]);
    assert_eq!(*recording.sleeps.lock().expect("unpoisoned"), vec![250]);
}

/// Given a request holding a planted key in its authorization, api-key, token and cookie headers,
/// when it is formatted with `Debug`, then those values are redacted and the other fields shown
/// (promise-rs-02).
#[test]
fn a_request_debug_redacts_secret_header_values() {
    let planted = "sk-PLANTED0123456789abcdef";
    let request = HttpRequest {
        method: "POST".to_owned(),
        url: "https://api.example.invalid/v1/chat/completions".to_owned(),
        headers: vec![
            ("Authorization".to_owned(), format!("Bearer {planted}")),
            ("x-api-key".to_owned(), planted.to_owned()),
            ("x-auth-token".to_owned(), planted.to_owned()),
            ("cookie".to_owned(), format!("session={planted}")),
            ("content-type".to_owned(), "application/json".to_owned()),
        ],
        body: b"{}".to_vec(),
    };

    let printed = format!("{request:?}");
    assert!(!printed.contains("PLANTED"), "{printed}");
    assert_eq!(
        printed,
        r#"HttpRequest { method: "POST", url: "https://api.example.invalid/v1/chat/completions", headers: [("Authorization", "[REDACTED]"), ("x-api-key", "[REDACTED]"), ("x-auth-token", "[REDACTED]"), ("cookie", "[REDACTED]"), ("content-type", "application/json")], body: [123, 125] }"#
    );
    assert!(!format!("{request:#?}").contains("PLANTED"));
}

#[test]
fn a_request_debug_redacts_url_credentials() {
    let planted = "sk-PLANTED0123456789abcdef";
    let request = HttpRequest {
        method: "GET".to_owned(),
        url: format!(
            "https://user:{planted}@api.example.invalid/v1/models?KEY={planted}&model=m&api-key={planted}&access_token={planted}&token={planted}&api_key={planted}#frag"
        ),
        ..HttpRequest::default()
    };

    let printed = format!("{request:?}");
    assert!(!printed.contains("PLANTED"), "{printed}");
    assert!(
        printed.contains(r#"url: "https://[REDACTED]@api.example.invalid/v1/models?KEY=[REDACTED]&model=m&api-key=[REDACTED]&access_token=[REDACTED]&token=[REDACTED]&api_key=[REDACTED]#frag""#),
        "{printed}"
    );
    assert!(!format!("{request:#?}").contains("PLANTED"));
    let plain = HttpRequest {
        url: "https://api.example.invalid/v1?monkey=1&tokens=2".to_owned(),
        ..request
    };
    assert!(
        format!("{plain:?}").contains(r#"url: "https://api.example.invalid/v1?monkey=1&tokens=2""#)
    );
}
