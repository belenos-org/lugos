// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/record-http-exchanges-without-secrets.test.ts
//!
//! Task: record the HTTP exchanges of a test once, into cassettes that hold no secret, and check a
//! text for key-like values with `find_key_like`. Recording reaches a real service only through
//! the transport it is given: here a stand-in, so the test stays offline. Replay is in
//! usage_replay_recorded_http_exchanges.rs.

mod support;

use futures::executor::block_on;
use lugos_testing::{
    Cassette, CassetteBody, CassetteFormField, Fetch, HttpRequest, Mode, RecordReplayOptions,
    find_key_like, record_replay,
};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;
use support::{Service, TempDir, multipart, response, upload};

fn recording(dir: &Path, fetch: Arc<dyn Fetch>) -> RecordReplayOptions {
    let mut options = RecordReplayOptions::default();
    options.dir = dir.to_path_buf();
    options.mode = Mode::Record;
    options.fetch = Some(fetch);
    options
}

/// FR-K4: given recordReplay in record mode with an Authorization header and a key-like value,
/// when it writes a cassette, then neither secret is in the file
#[test]
fn record_mode_writes_no_secret() {
    let dir = TempDir::new();
    let token = "sk-test0123456789abcdefABCDEF";
    let key_like = "0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c";
    // The service stand-in; in a real recording, your own transport.
    let service = Service::new(vec![response(200, &[], &json!({ "echo": key_like }).to_string())]);
    let record = record_replay(recording(dir.path(), service.fetch()));

    let request = HttpRequest::new("POST", "https://api.example.invalid/v1/chat")
        .with_header("Authorization", &format!("Bearer {token}"))
        .with_header("content-type", "application/json")
        .with_body(json!({ "secret": key_like, "prompt": "hi" }).to_string());
    let response = block_on(record.fetch(request)).expect("recorded");

    // The service and the caller see the real values; only the file is redacted.
    let body: Value = serde_json::from_slice(&response.body).expect("JSON");
    assert_eq!(body, json!({ "echo": key_like }));
    let sent: Vec<Option<String>> = service
        .received
        .lock()
        .expect("lock")
        .iter()
        .map(|request| request.header("authorization").map(str::to_owned))
        .collect();
    assert_eq!(sent, [Some(format!("Bearer {token}"))]);
    // One file per exchange, named <nnn>-<method>-<path>.json, so they replay in order.
    assert_eq!(dir.files(), ["001-post-v1-chat.json"]);
    let written = dir.only_cassette();
    assert!(written.contains("api.example.invalid/v1/chat"));
    assert!(!written.contains(token));
    assert!(!written.contains(key_like));
    assert_eq!(find_key_like(&written), Vec::<String>::new());
}

/// FR-AU6: given recording with authorization, api-key, x-api-key and a header listed in
/// redactHeaders, when cassettes are written, then none of the values is in the files
#[test]
fn secret_and_listed_headers_are_redacted() {
    let dir = TempDir::new();
    // Short, plain values: only header redaction can remove them, not the key-like scan.
    let secrets = [
        ("authorization", "Basic plain-authz"),
        ("api-key", "plain-api-key"),
        ("x-api-key", "plain-x-api-key"),
        ("x-tenant-secret", "plain-tenant"),
    ];
    let service = Service::new(vec![response(200, &secrets, "ok")]);
    let mut options = recording(dir.path(), service.fetch());
    // Header names are compared without case.
    options.redact_headers = vec!["X-Tenant-Secret".to_owned()];

    let mut request = HttpRequest::new("POST", "https://api.example.invalid/v1/chat")
        .with_header("content-type", "application/json")
        .with_body("{}");
    for (name, value) in secrets {
        request = request.with_header(name, value);
    }
    block_on(record_replay(options).fetch(request)).expect("recorded");

    let written = dir.only_cassette();
    let cassette: Cassette = serde_json::from_str(&written).expect("a cassette");
    assert_eq!(cassette.request.headers["x-tenant-secret"], "[REDACTED]");
    assert_eq!(cassette.response.headers["x-tenant-secret"], "[REDACTED]");
    assert_eq!(cassette.request.headers["authorization"], "[REDACTED]");
    for (_, value) in secrets {
        assert!(!written.contains(value), "{value}");
    }
}

/// given a multipart upload, when it is recorded, then the cassette keeps its fields without the
/// boundary, and the file as its size and SHA-256 digest rather than its bytes
#[test]
fn a_multipart_file_is_recorded_as_its_size_and_digest() {
    let dir = TempDir::new();
    let service = Service::new(vec![response(200, &[], "ok")]);
    let audio: Vec<u8> = (0..=255).collect();
    let body = multipart("XyZ", &[("model", "m")], &[("file", "a.wav", "audio/wav", &audio)]);

    let request = upload("https://api.example.invalid/v1/audio/transcriptions", "XyZ", body);
    block_on(record_replay(recording(dir.path(), service.fetch())).fetch(request))
        .expect("recorded");

    let written = dir.only_cassette();
    let expected = CassetteBody::Multipart {
        multipart: vec![
            CassetteFormField::Value { name: "model".to_owned(), value: "m".to_owned() },
            CassetteFormField::File {
                name: "file".to_owned(),
                filename: "a.wav".to_owned(),
                media_type: "audio/wav".to_owned(),
                size: 256,
                // In groups of eight, so that the secret scan does not take the digest for a key.
                sha256: "40aff2e9 d2d8922e 47afd464 8e696749 7158785f bd1da870 e7110266 bf944880"
                    .to_owned(),
            },
        ],
    };
    let cassette: Cassette = serde_json::from_str(&written).expect("a cassette");
    assert_eq!(cassette.request.body, expected);
    assert_eq!(find_key_like(&written), Vec::<String>::new());
}

/// given texts with and without keys, when findKeyLike scans them, then it finds bearer tokens,
/// sk- keys, UUID-shaped keys and long hex or base64 strings, and ignores ordinary text and short
/// ids
#[test]
fn find_key_like_finds_keys_and_ignores_text() {
    assert_eq!(find_key_like("Authorization: Bearer abcDEF123456789xyz").len(), 1);
    assert_eq!(find_key_like("key sk-proj-AbCdEf0123456789ghij").len(), 1);
    assert_eq!(
        find_key_like("secret 0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c"),
        ["0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c"]
    );
    assert_eq!(find_key_like("k=0123456789abcdef0123456789abcdef").len(), 1);
    assert_eq!(find_key_like("k=QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTBhYmNkZWY=").len(), 1);
    let ordinary = r#"{"id":"chatcmpl-123","model":"m","content":"Hello, world!"}"#;
    assert_eq!(find_key_like(ordinary), Vec::<String>::new());
}

/// given cookies, a token header, a key in the URL and a key in a form field, when the exchange is
/// recorded, then none of them is in the cassette
#[test]
fn cookies_tokens_and_keys_in_urls_and_forms_are_redacted() {
    let dir = TempDir::new();
    let key = "sk-live0123456789abcdefABCDEF";
    let secrets = ["session=plain-cookie", "id=plain-set-cookie", "plain-auth-token", key];
    let service = Service::new(vec![response(200, &[("set-cookie", "id=plain-set-cookie")], "ok")]);
    let body = multipart("b0und", &[("prompt", "hi"), ("token", key)], &[]);

    let request =
        upload(&format!("https://api.example.invalid/v1/upload?api_key={key}"), "b0und", body)
            .with_header("cookie", "session=plain-cookie")
            .with_header("x-auth-token", "plain-auth-token");
    block_on(record_replay(recording(dir.path(), service.fetch())).fetch(request))
        .expect("recorded");

    let written = dir.only_cassette();
    let cassette: Cassette = serde_json::from_str(&written).expect("a cassette");
    assert_eq!(cassette.request.headers["cookie"], "[REDACTED]");
    assert_eq!(cassette.request.headers["x-auth-token"], "[REDACTED]");
    assert_eq!(cassette.response.headers["set-cookie"], "[REDACTED]");
    assert_eq!(cassette.request.url, "https://api.example.invalid/v1/upload?api_key=[REDACTED]");
    let fields = vec![
        CassetteFormField::Value { name: "prompt".to_owned(), value: "hi".to_owned() },
        CassetteFormField::Value { name: "token".to_owned(), value: "[REDACTED]".to_owned() },
    ];
    assert_eq!(cassette.request.body, CassetteBody::Multipart { multipart: fields });
    for secret in secrets {
        assert!(!written.contains(secret), "{secret}");
    }
    assert_eq!(find_key_like(&written), Vec::<String>::new());
}
