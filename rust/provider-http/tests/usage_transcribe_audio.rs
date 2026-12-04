// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/transcribe-audio.test.ts
//!
//! User task: turn a recording into text through an audio-transcriptions endpoint
//! (`POST /audio/transcriptions`). `provider.transcription(model_id, credentials)` is a
//! `TranscriptionPort`: `transcribe` sends the audio as a multipart form and returns the text, the
//! language and the timed segments; it fails with a `ProviderError` when the exchange fails. Rust
//! audio is bytes (the reference's `Blob` case sends bytes), and a transcription is aborted by
//! dropping its future (divergence D-3), so the reference's aborted-signal check has no
//! counterpart.

mod support;

use futures::executor::block_on;
use lugos_core::{BoxError, TranscriptionRequest, TranscriptionResponse, TranscriptionSegment};
use lugos_provider_http::{
    CredentialOptions, HttpProvider, HttpRequest, ProviderError, ProviderErrorCode, Supplied,
    resolvable,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{Scripted, header_of, provider_with, reply};

const BASE_URL: &str = "https://inference.example.com/v1";

/// A transcription endpoint answering `status` with the JSON `answer`, keeping each request.
fn endpoint(status: u16, answer: &Value) -> Scripted {
    let headers = [("content-type", "application/json")];
    Scripted::new(vec![reply(status, &headers, &answer.to_string())])
}

fn provider(
    transport: &Scripted,
    edit: impl FnOnce(&mut lugos_provider_http::HttpProviderConfig),
) -> HttpProvider {
    provider_with(Arc::new(transport.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        edit(config);
    })
}

fn audio(bytes: &[u8], media_type: &str, language: Option<&str>) -> TranscriptionRequest {
    let mut request = TranscriptionRequest::default();
    request.audio = bytes.to_vec();
    request.media_type = media_type.to_owned();
    request.language = language.map(str::to_owned);
    request
}

/// One part of a multipart form: its name, its file name and media type for a file, its bytes.
#[derive(Debug, PartialEq)]
struct Part {
    name: String,
    filename: Option<String>,
    media_type: Option<String>,
    content: Vec<u8>,
}

/// The parts of a multipart/form-data request, read from its bytes with the boundary of its
/// content type.
fn form(request: &HttpRequest) -> Vec<Part> {
    let content_type = header_of(request, "content-type").expect("a content type");
    let boundary = content_type.split("boundary=").nth(1).expect("a boundary");
    let delimiter = format!("--{boundary}").into_bytes();
    let body = &request.body;
    let mut starts = Vec::new();
    let mut at = 0;
    while at + delimiter.len() <= body.len() {
        if body[at..].starts_with(&delimiter) {
            starts.push(at);
            at += delimiter.len();
        } else {
            at += 1;
        }
    }
    let mut parts = Vec::new();
    for pair in starts.windows(2) {
        // Each part is `--boundary\r\n<head>\r\n\r\n<content>\r\n`.
        let part = &body[pair[0] + delimiter.len() + 2..pair[1] - 2];
        let split = part.windows(4).position(|window| window == b"\r\n\r\n").expect("a head");
        let head = String::from_utf8_lossy(&part[..split]).into_owned();
        let quoted = |key: &str| {
            let from = head.find(&format!("{key}=\""))? + key.len() + 2;
            Some(head[from..from + head[from..].find('"')?].to_owned())
        };
        let media_type =
            head.lines().find_map(|line| line.strip_prefix("Content-Type: ")).map(str::to_owned);
        parts.push(Part {
            name: quoted("name").expect("a name"),
            filename: quoted("filename"),
            media_type,
            content: part[split + 4..].to_vec(),
        });
    }
    parts
}

fn failure(result: Result<TranscriptionResponse, BoxError>) -> ProviderError {
    let error: Box<ProviderError> =
        result.expect_err("transcribe fails").downcast().expect("a ProviderError");
    *error
}

/// given a WAV recording, a language and a model with an x-api-key header, when transcribe runs,
/// then a multipart form with file, model, language and verbose_json is sent with that header and
/// no Authorization, and the text, the language and each segment come back
#[test]
fn wav_with_language_and_header() {
    let transport = endpoint(
        200,
        &json!({
            "task": "transcribe",
            "language": "french",
            "duration": 2,
            "text": "Bonjour. Au revoir.",
            "segments": [
                { "id": 0, "seek": 0, "start": 0, "end": 1, "text": " Bonjour.", "tokens": [1] },
                { "id": 1, "seek": 0, "start": 1, "end": 2, "text": " Au revoir.", "tokens": [2] },
            ],
        }),
    );
    let provider = provider(&transport, |config| {
        config.name = "p".to_owned();
        config.headers =
            Some(Supplied::Value(vec![("Content-Type".to_owned(), "text/plain".to_owned())]));
    });
    let mut credentials = CredentialOptions::default();
    credentials.headers = Some(Supplied::Resolve(resolvable(|| async {
        Ok(vec![("x-api-key".to_owned(), "fake-key".to_owned())])
    })));
    let listener = provider.transcription("listener", credentials).expect("a model");

    let transcript =
        block_on(listener.transcribe(audio(b"RIFF fake audio WAVE", "audio/wav", Some("fr"))))
            .expect("a transcript");

    assert_eq!(listener.id(), "p:listener");
    let segment = |start: f64, end: f64, text: &str| TranscriptionSegment {
        start,
        end,
        text: text.to_owned(),
    };
    assert_eq!(
        transcript,
        TranscriptionResponse {
            text: "Bonjour. Au revoir.".to_owned(),
            segments: vec![segment(0.0, 1.0, " Bonjour."), segment(1.0, 2.0, " Au revoir.")],
            language: Some("french".to_owned()),
        }
    );
    let requests = transport.requests();
    assert_eq!(requests.len(), 1);
    let sent = &requests[0];
    assert_eq!(sent.url, format!("{BASE_URL}/audio/transcriptions"));
    assert_eq!(header_of(sent, "x-api-key").as_deref(), Some("fake-key"));
    assert_eq!(header_of(sent, "authorization"), None);
    let content_type = header_of(sent, "content-type").unwrap_or_default();
    assert!(content_type.starts_with("multipart/form-data; boundary="), "{content_type}");
    // The file part is typed with the request's media type, as sent on the wire.
    let text = String::from_utf8_lossy(&sent.body);
    assert!(text.contains("filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n"), "{text}");
    let parts = form(sent);
    let names: Vec<&str> = parts.iter().map(|part| part.name.as_str()).collect();
    assert_eq!(names, ["file", "model", "language", "response_format"]);
    assert_eq!(
        (parts[0].filename.as_deref(), parts[0].content.as_slice()),
        (Some("audio.wav"), b"RIFF fake audio WAVE".as_slice())
    );
    let values: Vec<String> =
        parts[1..].iter().map(|part| String::from_utf8_lossy(&part.content).into_owned()).collect();
    assert_eq!(values, ["listener", "fr", "verbose_json"]);
}

/// given a Blob without a language and an endpoint that returns no segments, when transcribe
/// runs, then no language is sent and segments is empty
#[test]
fn no_language_and_no_segments() {
    let transport = endpoint(200, &json!({ "text": "Hi." }));

    let transcript = block_on(
        provider(&transport, |_| {})
            .transcription("t", CredentialOptions::default())
            .expect("a model")
            .transcribe(audio(b"ogg bytes", "audio/ogg", None)),
    )
    .expect("a transcript");

    assert_eq!(
        transcript,
        TranscriptionResponse { text: "Hi.".to_owned(), segments: Vec::new(), language: None }
    );
    let requests = transport.requests();
    assert_eq!(requests.len(), 1);
    let text = String::from_utf8_lossy(&requests[0].body);
    assert!(text.contains("filename=\"audio.ogg\"\r\nContent-Type: audio/ogg\r\n"), "{text}");
    let names: Vec<String> = form(&requests[0]).into_iter().map(|part| part.name).collect();
    assert_eq!(names, ["file", "model", "response_format"]);
}

/// given each media type, when transcribe runs, then the file is named audio.<extension>, since
/// endpoints read the format from it
#[test]
fn file_name_from_the_media_type() {
    let mut names = Vec::new();
    for media_type in [
        "audio/mpeg",
        "audio/x-wav",
        "audio/wave",
        "audio/webm; codecs=opus",
        "audio/flac",
        "application/octet-stream",
        "nonsense",
    ] {
        let transport = endpoint(200, &json!({ "text": "Bonjour." }));
        let model = provider(&transport, |_| {})
            .transcription("t", CredentialOptions::default())
            .expect("a model");
        block_on(model.transcribe(audio(&[1], media_type, None))).ok();
        let requests = transport.requests();
        let file = requests.first().map(form).and_then(|parts| parts.into_iter().next());
        names.push(file.and_then(|file| file.filename).unwrap_or_default());
    }
    assert_eq!(
        names,
        [
            "audio.mp3",
            "audio.wav",
            "audio.wav",
            "audio.webm",
            "audio.flac",
            "audio.octet-stream",
            "audio"
        ]
    );
}

/// given a response without text, with a malformed segment or an HTTP error, and an aborted
/// signal, when transcribe runs, then it rejects with a ProviderError, or with the abort reason
#[test]
fn malformed_and_refused() {
    for body in [
        json!({ "segments": [] }),
        json!({ "text": "Hi.", "segments": [{ "start": 0, "text": "Hi." }] }),
        json!("Hi."),
    ] {
        let transport = endpoint(200, &body);
        let model = provider(&transport, |_| {})
            .transcription("t", CredentialOptions::default())
            .expect("a model");
        let error = failure(block_on(model.transcribe(audio(&[1], "audio/wav", None))));
        assert_eq!((error.status, error.code), (200, ProviderErrorCode::ProviderError), "{body}");
    }

    let refused = endpoint(
        400,
        &json!({ "error": { "message": "unsupported format", "code": "bad_audio" } }),
    );
    let model = provider(&refused, |_| {})
        .transcription("t", CredentialOptions::default())
        .expect("a model");
    let error = failure(block_on(model.transcribe(audio(&[1], "audio/wav", None))));
    assert_eq!(
        (error.status, error.provider_code.as_deref(), error.retryable),
        (400, Some("bad_audio"), false)
    );
    // The aborted signal of the reference has no counterpart (divergence D-3).
}
