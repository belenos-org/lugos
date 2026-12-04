// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/replay-recorded-http-exchanges.test.ts
//!
//! Task: test code that speaks HTTP offline, by passing it a transport that replays recorded
//! cassettes. `record_replay` returns a value implementing `Fetch`; pass it wherever the code
//! under test takes its transport. Recording is in usage_record_http_exchanges_without_secrets.rs.

mod support;

use futures::executor::block_on;
use lugos_core::BoxError;
use lugos_testing::{
    Cassette, CassetteBody, CassetteRequest, CassetteResponse, Fetch, HttpRequest, HttpResponse,
    Mode, RecordReplay, RecordReplayOptions, record_replay,
};
use serde_json::json;
use std::collections::BTreeMap;
use std::path::Path;
use support::{Service, TempDir, multipart, response, upload};

/// The code under test: a client that takes its transport, as every lugos adapter does.
fn today(fetch: &dyn Fetch, city: &str) -> Result<(u16, String), BoxError> {
    let body = json!({ "city": city, "units": "metric" }).to_string();
    let request = HttpRequest::new("POST", "https://api.example.invalid/v1/weather")
        .with_header("content-type", "application/json")
        .with_body(body);
    let response = block_on(fetch.fetch(request))?;
    Ok((response.status, response.text()))
}

fn options(dir: &Path, mode: Mode) -> RecordReplayOptions {
    let mut options = RecordReplayOptions::default();
    options.dir = dir.to_path_buf();
    options.mode = mode;
    options
}

/// Records each request through a stand-in service, then returns a replaying transport.
fn recorded(dir: &Path, replies: &[&str], requests: impl Fn(&dyn Fetch)) -> RecordReplay {
    let service = Service::new(replies.iter().map(|reply| response(200, &[], reply)).collect());
    let mut record = options(dir, Mode::Record);
    record.fetch = Some(service.fetch());
    requests(&record_replay(record));
    record_replay(options(dir, Mode::Replay))
}

fn send(fetch: &dyn Fetch, request: HttpRequest) -> Result<HttpResponse, String> {
    block_on(fetch.fetch(request)).map_err(|error| error.to_string())
}

/// FR-K3: given recordReplay in replay mode, when a request has no matching cassette, then it
/// throws, and a matching request returns the recorded response
#[test]
fn replay_serves_the_matching_cassette_and_refuses_another_request() {
    let dir = TempDir::new();
    let cassette = Cassette {
        request: CassetteRequest {
            method: "POST".to_owned(),
            url: "https://api.example.invalid/v1/weather".to_owned(),
            headers: BTreeMap::new(),
            body: CassetteBody::Text(r#"{"units":"metric","city":"Paris"}"#.to_owned()),
        },
        response: CassetteResponse {
            status: 201,
            headers: BTreeMap::from([("content-type".to_owned(), "text/plain".to_owned())]),
            body: "sunny".to_owned(),
        },
    };
    let text = serde_json::to_string(&cassette).expect("serializable");
    std::fs::write(dir.path().join("001-post-v1-weather.json"), text).expect("written");
    let replay = record_replay(options(dir.path(), Mode::Replay));

    // JSON bodies match with their keys sorted, so key order does not matter.
    assert_eq!(today(&replay, "Paris").expect("a response"), (201, "sunny".to_owned()));
    // The error a user meets most: the request changed, so no cassette matches.
    let error = today(&replay, "Lyon").expect_err("no cassette matches");
    assert_eq!(
        error.to_string(),
        format!(
            "recordReplay: no cassette in {} matches POST https://api.example.invalid/v1/weather",
            dir.path().display()
        )
    );
}

/// given two recorded identical requests, when they are replayed, then each gets its own response
/// in order, and a third is refused
#[test]
fn identical_requests_get_their_responses_in_order() {
    let dir = TempDir::new();
    let replay = recorded(dir.path(), &["first", "second"], |fetch| {
        today(fetch, "Paris").expect("recorded");
        today(fetch, "Paris").expect("recorded");
    });

    assert_eq!(today(&replay, "Paris").expect("first"), (200, "first".to_owned()));
    assert_eq!(today(&replay, "Paris").expect("second"), (200, "second".to_owned()));
    assert!(today(&replay, "Paris").expect_err("refused").to_string().contains("no cassette"));
}

/// given a recorded GET, when a POST or another body is sent to the same URL, then no cassette
/// matches; a Request object matches like its parts
#[test]
fn method_and_body_are_part_of_the_match() {
    let dir = TempDir::new();
    let url = "https://api.example.invalid/v1/models";
    let replay = recorded(dir.path(), &["models", "again"], |fetch| {
        send(fetch, HttpRequest::new("GET", url)).expect("recorded");
        send(fetch, HttpRequest::new("GET", url)).expect("recorded");
    });

    let post = send(&replay, HttpRequest::new("POST", url)).expect_err("no cassette");
    assert!(post.contains("no cassette") && post.contains(" POST "), "{post}");
    let body = send(&replay, HttpRequest::new("POST", url).with_body("a")).expect_err("no match");
    assert!(body.contains("no cassette"), "{body}");
    // Rust has one request type, so a request matches by its parts alone.
    assert_eq!(send(&replay, HttpRequest::new("GET", url)).expect("models").text(), "models");
    assert_eq!(send(&replay, HttpRequest::new("GET", url)).expect("again").text(), "again");
}

/// given a multipart upload, when it is replayed with another boundary, then it matches field by
/// field; another file does not match
#[test]
fn multipart_uploads_match_field_by_field() {
    let dir = TempDir::new();
    let url = "https://api.example.invalid/v1/audio/transcriptions";
    let audio: Vec<u8> = (0..=255).collect();
    let form = |boundary: &str, file: &[u8]| {
        upload(
            url,
            boundary,
            multipart(boundary, &[("model", "m")], &[("file", "a.wav", "audio/wav", file)]),
        )
    };
    let replay = recorded(dir.path(), &["one", "two"], |fetch| {
        send(fetch, form("recorded-boundary", &audio)).expect("recorded");
        send(fetch, form("recorded-boundary", &audio)).expect("recorded");
    });

    assert_eq!(send(&replay, form("first-boundary", &audio)).expect("one").text(), "one");
    let other = send(&replay, form("other", &audio[1..])).expect_err("another file");
    assert!(other.contains("no cassette"), "{other}");
    assert_eq!(send(&replay, form("recorded-boundary", &audio)).expect("two").text(), "two");
}

/// given a malformed multipart body, when it is recorded and replayed, then it matches as text
#[test]
fn a_malformed_multipart_body_matches_as_text() {
    let dir = TempDir::new();
    let request = HttpRequest::new("POST", "https://api.example.invalid/v1/upload")
        .with_header("content-type", "multipart/form-data; boundary=b")
        .with_body("--b\r\nno blank line");
    let replay = recorded(dir.path(), &["ok"], |fetch| {
        send(fetch, request.clone()).expect("recorded");
    });
    assert_eq!(send(&replay, request).expect("ok").text(), "ok");
}

/// given a folder that does not exist, a file that is not a cassette, or an aborted signal, when
/// a request is replayed, then it rejects
#[test]
fn missing_folders_bad_files_and_dropped_requests() {
    let url = "https://api.example.invalid/v1/chat";
    let base = TempDir::new();
    let missing = record_replay(options(&base.path().join("missing"), Mode::Replay));
    assert!(
        send(&missing, HttpRequest::new("GET", url)).expect_err("none").contains("no cassette")
    );

    let dir = TempDir::new();
    let malformed = json!({
        "request": { "method": "POST", "url": url, "headers": {},
            "body": { "multipart": [{ "name": "file", "filename": "a.wav", "size": 1 }] } },
        "response": { "status": 200, "headers": {}, "body": "ok" },
    });
    std::fs::write(dir.path().join("001.json"), malformed.to_string()).expect("written");
    let error =
        send(&record_replay(options(dir.path(), Mode::Replay)), HttpRequest::new("POST", url))
            .expect_err("not a cassette");
    assert!(error.ends_with("is not a cassette"), "{error}");

    // Rust aborts a request by dropping its future: dropped before it runs, it exchanges nothing.
    for mode in [Mode::Replay, Mode::Record] {
        let folder = TempDir::new();
        let service = Service::new(vec![response(200, &[], "{}")]);
        let mut aborted = options(folder.path(), mode);
        aborted.fetch = Some(service.fetch());
        drop(record_replay(aborted).fetch(HttpRequest::new("POST", url)));
        assert!(service.received.lock().expect("lock").is_empty());
        assert!(folder.files().is_empty());
    }
}

/// given a recorded 429 with JSON headers at a URL with a query, when it is replayed, then the
/// status and headers come back, and another query finds no cassette
#[test]
fn status_headers_and_query_are_replayed() {
    let dir = TempDir::new();
    let url = "https://api.example.invalid/v1/items?page=2";
    let service = Service::new(vec![response(
        429,
        &[("content-type", "application/json"), ("retry-after", "1")],
        r#"{"error":"slow down"}"#,
    )]);
    let mut record = options(dir.path(), Mode::Record);
    record.fetch = Some(service.fetch());
    send(&record_replay(record), HttpRequest::new("GET", url)).expect("recorded");
    let replay = record_replay(options(dir.path(), Mode::Replay));

    // The query string is part of the URL a cassette matches.
    let other = HttpRequest::new("GET", "https://api.example.invalid/v1/items?page=3");
    assert!(send(&replay, other).expect_err("no cassette").contains("no cassette"));
    let response = send(&replay, HttpRequest::new("GET", url)).expect("replayed");
    assert_eq!(response.status, 429);
    assert_eq!(response.header("content-type"), Some("application/json"));
    assert_eq!(response.header("retry-after"), Some("1"));
    let body: serde_json::Value = serde_json::from_slice(&response.body).expect("JSON");
    assert_eq!(body, json!({ "error": "slow down" }));
}

/// given a recorded 204 and a response the service sent compressed, when they are replayed, then
/// the 204 has an empty body and the other is the decoded text, with no content-encoding left to
/// decode again
#[test]
fn empty_and_decoded_bodies_are_replayed_as_recorded() {
    let dir = TempDir::new();
    // The transport has already decoded the body; the header still says gzip.
    let service = Service::new(vec![
        response(204, &[], ""),
        response(200, &[("content-encoding", "gzip")], "decoded text"),
    ]);
    let mut record = options(dir.path(), Mode::Record);
    record.fetch = Some(service.fetch());
    let record = record_replay(record);
    send(&record, HttpRequest::new("DELETE", "https://api.example.invalid/v1/items/1"))
        .expect("recorded");
    send(&record, HttpRequest::new("GET", "https://api.example.invalid/v1/items/2"))
        .expect("recorded");
    let replay = record_replay(options(dir.path(), Mode::Replay));

    let deleted =
        send(&replay, HttpRequest::new("DELETE", "https://api.example.invalid/v1/items/1"))
            .expect("204");
    assert_eq!((deleted.status, deleted.text()), (204, String::new()));
    let read = send(&replay, HttpRequest::new("GET", "https://api.example.invalid/v1/items/2"))
        .expect("200");
    assert_eq!(read.header("content-encoding"), None);
    assert_eq!(read.text(), "decoded text");
}
