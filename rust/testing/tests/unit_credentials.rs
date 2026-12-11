// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Credentials kept out of `Debug` output and cassettes (promise-rs-02, promise-py-01): the
//! request's `Debug` redacts secret header values, and a recorded URL loses its userinfo and the
//! values of its well-known key parameters, whatever their length.

mod support;

use lugos_core::HttpTransport;
use lugos_testing::{Mode, RecordReplayOptions, find_key_like, record_replay};
use std::path::Path;
use std::sync::Arc;
use support::{Service, TempDir, request, response, send};

fn options(
    dir: &Path,
    mode: Mode,
    transport: Option<Arc<dyn HttpTransport>>,
) -> RecordReplayOptions {
    let mut options = RecordReplayOptions::default();
    options.dir = dir.to_path_buf();
    options.mode = mode;
    options.transport = transport;
    options
}

/// Given a request of the deprecated `lugos_testing::HttpRequest` holding a planted key in its
/// authorization and api-key headers, when it is formatted with `Debug`, then neither value is
/// printed (`lugos_core::HttpRequest`'s own test is in `lugos-core`).
#[test]
#[allow(deprecated)]
fn a_request_debug_redacts_secret_header_values() {
    let planted = "sk-PLANTED0123456789abcdef";
    let request = lugos_testing::HttpRequest::new("POST", "https://api.example.invalid/v1/chat")
        .with_header("authorization", &format!("Bearer {planted}"))
        .with_header("API-Key", "PLANTED-short")
        .with_header("content-type", "application/json");

    let printed = format!("{request:?}");
    assert!(!printed.contains("PLANTED"), "{printed}");
    assert!(printed.contains(r#"("authorization", "[REDACTED]")"#), "{printed}");
    assert!(printed.contains(r#"("content-type", "application/json")"#), "{printed}");
    assert!(!format!("{request:#?}").contains("PLANTED"));
}

/// Given a URL with userinfo and short values in its key, api_key, api-key, access_token and
/// token parameters, when the exchange is recorded, then the cassette holds none of them and the
/// same URL replays from it.
#[test]
fn a_recorded_url_loses_its_userinfo_and_key_parameters() {
    let dir = TempDir::new();
    let url = "https://alice:hunter2-pass@api.example.invalid/v1/chat?key=AIzaShort39&API_KEY=plain-k2\
               &api-key=plain-k3&access_token=plain-k4&token=plain-k5&api-version=2024-10-21&empty=";
    let service = Service::new(vec![response(200, &[], "ok")]);
    let record = record_replay(options(dir.path(), Mode::Record, Some(service.transport())));

    send(&record, request("GET", url)).expect("recorded");

    let written = dir.only_cassette();
    for secret in
        ["alice", "hunter2-pass", "AIzaShort39", "plain-k2", "plain-k3", "plain-k4", "plain-k5"]
    {
        assert!(!written.contains(secret), "{secret} in {written}");
    }
    assert!(
        written.contains(
            "https://[REDACTED]@api.example.invalid/v1/chat?key=[REDACTED]&API_KEY=[REDACTED]\
             &api-key=[REDACTED]&access_token=[REDACTED]&token=[REDACTED]\
             &api-version=2024-10-21&empty="
        ),
        "{written}"
    );
    assert_eq!(find_key_like(&written), Vec::<String>::new());

    let replay = record_replay(options(dir.path(), Mode::Replay, None));
    let replayed = send(&replay, request("GET", url)).expect("replayed");
    assert_eq!(replayed.body, b"ok");
}
