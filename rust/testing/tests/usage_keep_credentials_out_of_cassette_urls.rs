// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/keep-credentials-out-of-cassette-urls.test.ts
//!
//! Task: record exchanges whose URL carries a key, and commit cassettes that do not
//! (docs/guides/testing.md, "HTTP through cassettes"). Some services take their key as a query
//! parameter; `record_replay` redacts the value of `key`, `api_key`, `api-key`, `access_token` and
//! `token`, whatever its length, and a URL's userinfo, and the same URL still replays
//! (promise-py-01).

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

/// Records `url` once through a service answering `ok`, checks that it replays from the cassette,
/// and returns the cassette's text.
fn record_then_replay(url: &str) -> String {
    let dir = TempDir::new();
    let service = Service::new(vec![response(200, &[], "ok")]);
    let record = record_replay(options(dir.path(), Mode::Record, Some(service.transport())));
    send(&record, request("GET", url)).expect("recorded");
    let written = dir.only_cassette();
    let replay = record_replay(options(dir.path(), Mode::Replay, None));
    let replayed = send(&replay, request("GET", url)).expect("replayed");
    assert_eq!(replayed.body, b"ok");
    written
}

/// given a URL with short values in its key, api_key, api-key, access_token and token parameters,
/// when the exchange is recorded, then the cassette holds none of them and the same URL replays
/// from it
#[test]
fn key_parameters_are_redacted() {
    let written = record_then_replay(
        "https://api.example.invalid/v1/chat?key=AIzaShort39&API_KEY=plain-k2&api-key=plain-k3\
         &access_token=plain-k4&token=plain-k5&api-version=2024-10-21&empty=",
    );

    // Whatever their length: a short key escapes the key-like scan, not its parameter's name.
    assert!(
        written.contains(
            "https://api.example.invalid/v1/chat?key=[REDACTED]&API_KEY=[REDACTED]\
             &api-key=[REDACTED]&access_token=[REDACTED]&token=[REDACTED]\
             &api-version=2024-10-21&empty="
        ),
        "{written}"
    );
    for secret in ["AIzaShort39", "plain-k2", "plain-k3", "plain-k4", "plain-k5"] {
        assert!(!written.contains(secret), "{secret} in {written}");
    }
    assert_eq!(find_key_like(&written), Vec::<String>::new());
}

/// given a URL with userinfo, when the exchange is recorded, then no cassette holds the user or
/// the password
#[test]
fn userinfo_is_redacted() {
    let written = record_then_replay("https://alice:hunter2-pass@api.example.invalid/v1/models");

    assert!(written.contains("https://[REDACTED]@api.example.invalid/v1/models"), "{written}");
    assert!(!written.contains("alice"), "{written}");
    assert!(!written.contains("hunter2-pass"), "{written}");
}
