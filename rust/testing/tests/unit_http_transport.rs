// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `deny_network()` and `record_replay()` are a `lugos_core::HttpTransport`, so a test passes
//! them as is to `http_provider`, `connect_mcp` or `connect_a2a` (review of 11 Dec 2026, SDK-03;
//! follow-up `lugos-9tm.13`). A replayed body arrives as one chunk; `sleep` returns at once, since
//! a test transport has no timer; record mode reaches the service through `options.transport`.

mod support;

use futures::executor::block_on;
use futures::future::{BoxFuture, FutureExt};
use futures::stream::{self, StreamExt};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use lugos_testing::{Mode, NetworkAttempt, RecordReplayOptions, deny_network, record_replay};
use std::sync::{Arc, Mutex};
use support::TempDir;

const URL: &str = "https://api.example.invalid/v1/chat/completions";

/// A service whose answer's body arrives in two chunks, and which keeps the requests it received.
#[derive(Default)]
struct Chunked(Mutex<Vec<HttpRequest>>);

impl HttpTransport for Chunked {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.0.lock().expect("unpoisoned").push(request);
        let chunks = [b"{\"answer\":".to_vec(), b"42}".to_vec()];
        let body = stream::iter(chunks.map(Ok::<_, BoxError>)).boxed();
        let headers = vec![("content-type".to_owned(), "application/json".to_owned())];
        async move { Ok(HttpResponse { status: 200, headers, body }) }.boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

fn post(body: &str) -> HttpRequest {
    HttpRequest {
        method: "POST".to_owned(),
        url: URL.to_owned(),
        headers: vec![("authorization".to_owned(), "Bearer secret".to_owned())],
        body: body.as_bytes().to_vec(),
    }
}

/// A response's status, headers and body chunks.
type Chunks = (u16, Vec<(String, String)>, Vec<Vec<u8>>);

/// The status, headers and body chunks of `transport`'s answer to `request`.
fn answer(transport: &dyn HttpTransport, request: HttpRequest) -> Result<Chunks, String> {
    let response = block_on(transport.send(request)).map_err(|error| error.to_string())?;
    let chunks: Vec<Result<Vec<u8>, BoxError>> = block_on(response.body.collect());
    let chunks = chunks.into_iter().collect::<Result<_, _>>().map_err(|e| e.to_string())?;
    Ok((response.status, response.headers, chunks))
}

/// a denial is an HttpTransport: it refuses each request, records the attempt, and its sleep
/// returns at once
#[test]
fn a_denial_is_an_http_transport() {
    let denial = deny_network();
    let transport: Arc<dyn HttpTransport> = Arc::new(denial.clone());

    assert_eq!(
        answer(transport.as_ref(), post("{}")),
        Err(format!("denyNetwork: fetch to {URL} refused (tests run offline)"))
    );
    block_on(transport.sleep(60_000));

    let attempt = NetworkAttempt { api: "fetch".to_owned(), target: URL.to_owned() };
    assert_eq!(denial.attempts(), [attempt]);
}

/// a cassette transport is an HttpTransport: record mode reaches the service through
/// options.transport, and replay answers with the recorded body as one chunk
#[test]
fn a_cassette_transport_is_an_http_transport() {
    let dir = TempDir::new();
    let service = Arc::new(Chunked::default());
    let mut options = RecordReplayOptions::default();
    options.dir = dir.path().to_owned();
    options.mode = Mode::Record;
    options.transport = Some(service.clone());
    let record: Arc<dyn HttpTransport> = Arc::new(record_replay(options));

    let recorded = answer(record.as_ref(), post("{ \"b\": 1, \"a\": 2 }")).expect("recorded");
    assert_eq!(recorded.0, 200);
    assert_eq!(recorded.2.concat(), b"{\"answer\":42}");
    assert_eq!(service.0.lock().expect("unpoisoned").as_slice(), [post("{ \"b\": 1, \"a\": 2 }")]);
    assert_eq!(dir.files(), ["001-post-v1-chat-completions.json"]);
    assert!(!dir.only_cassette().contains("secret"));
    block_on(record.sleep(60_000));

    let mut options = RecordReplayOptions::default();
    options.dir = dir.path().to_owned();
    let replay: Arc<dyn HttpTransport> = Arc::new(record_replay(options));
    let replayed = answer(replay.as_ref(), post("{\"a\":2,\"b\":1}")).expect("replayed");
    let headers = vec![("content-type".to_owned(), "application/json".to_owned())];
    assert_eq!(replayed, (200, headers, vec![b"{\"answer\":42}".to_vec()]));
    block_on(replay.sleep(60_000));
    assert_eq!(
        answer(replay.as_ref(), post("{}")),
        Err(format!("recordReplay: no cassette in {} matches POST {URL}", dir.path().display()))
    );
}

/// the deprecated Fetch path still works: a denial refuses a fetch, and record mode reaches a
/// Fetch given as options.fetch when options.transport is None
#[test]
#[allow(deprecated)]
fn the_deprecated_fetch_path_still_works() {
    use lugos_testing::Fetch;
    let denial = deny_network();
    let refused = block_on(denial.fetch(lugos_testing::HttpRequest::new("GET", URL)));
    assert!(refused.is_err());
    assert_eq!(denial.attempts().len(), 1);

    let dir = TempDir::new();
    let mut options = RecordReplayOptions::default();
    options.dir = dir.path().to_owned();
    options.mode = Mode::Record;
    assert_eq!(
        answer(&record_replay(options.clone()), post("{}")),
        Err("recordReplay: record mode needs options.transport".to_owned())
    );
    let service = |_: lugos_testing::HttpRequest| -> BoxFuture<
        'static,
        Result<lugos_testing::HttpResponse, BoxError>,
    > {
        let body = b"ok".to_vec();
        async move { Ok(lugos_testing::HttpResponse { status: 201, headers: Vec::new(), body }) }
            .boxed()
    };
    options.fetch = Some(Arc::new(service));
    let recorded =
        block_on(record_replay(options).fetch(lugos_testing::HttpRequest::new("GET", URL)));
    let recorded = recorded.expect("recorded");
    assert_eq!((recorded.status, recorded.text()), (201, "ok".to_owned()));
    assert_eq!(dir.files(), ["001-get-v1-chat-completions.json"]);
}

/// record mode answers with the headers it recorded: names lowercased, secret ones redacted, and
/// without the encoding and length headers a replay must not apply again
#[test]
fn record_mode_answers_with_the_headers_it_recorded() {
    let dir = TempDir::new();
    let headers =
        [("Content-Type", "application/json"), ("Content-Length", "2"), ("Set-Cookie", "id=1")];
    let service = support::Service::new(vec![support::response(200, &headers, "{}")]);
    let mut options = RecordReplayOptions::default();
    options.dir = dir.path().to_owned();
    options.mode = Mode::Record;
    options.transport = Some(service.transport());

    let recorded = support::send(&record_replay(options), post("{}")).expect("recorded");
    let expected = [("content-type", "application/json"), ("set-cookie", "[REDACTED]")];
    let expected: Vec<_> =
        expected.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
    assert_eq!((recorded.text(), recorded.headers), ("{}".to_owned(), expected));
}
