// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The hand-written `multipart/form-data` encoder (RFC 7578): its bytes, and a form built from
//! the reference's transcription parts, matched part by part against the reference's cassette.

mod support;

use futures::executor::block_on;
use lugos_provider_http::internal::{FormPart, boundary, content_type, encode_form};
use lugos_provider_http::{HttpRequest, HttpTransport};
use support::Replay;

fn text(name: &str, value: &str) -> FormPart {
    FormPart::Text { name: name.to_owned(), value: value.to_owned() }
}

fn file(name: &str, filename: &str, media_type: &str, bytes: &[u8]) -> FormPart {
    let (name, filename, media_type) =
        (name.to_owned(), filename.to_owned(), media_type.to_owned());
    FormPart::File { name, filename, media_type, bytes: bytes.to_vec() }
}

/// FR-LANG45: given a text field and a file part, when the form is encoded, then each part is
/// delimited by the boundary, with its disposition, the file's media type and its bytes as is
#[test]
fn text_field_and_file_part() {
    let parts = [text("model", "m1"), file("file", "a.wav", "audio/wav", b"\x00RIFF\r\n")];
    let expected = b"--b0\r\n\
        Content-Disposition: form-data; name=\"model\"\r\n\r\n\
        m1\r\n\
        --b0\r\n\
        Content-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\n\
        Content-Type: audio/wav\r\n\r\n\
        \x00RIFF\r\n\r\n\
        --b0--\r\n";
    assert_eq!(
        String::from_utf8_lossy(&encode_form(&parts, "b0")),
        String::from_utf8_lossy(expected)
    );
    assert_eq!(content_type("b0"), "multipart/form-data; boundary=b0");
}

/// Quotes, CR and LF in a name are percent-encoded, as browsers encode form data
#[test]
fn names_are_escaped() {
    let body = encode_form(&[text("a\"b\r\nc", "v")], "b0");
    let head =
        "--b0\r\nContent-Disposition: form-data; name=\"a%22b%0D%0Ac\"\r\n\r\nv\r\n--b0--\r\n";
    assert_eq!(String::from_utf8_lossy(&body), head);
}

/// A boundary is `lugos-` and 24 base64url characters of 18 drawn bytes
#[test]
fn boundary_from_random() {
    assert_eq!(boundary(&|| 0.0), format!("lugos-{}", "A".repeat(24)));
    assert_eq!(boundary(&|| 0.999_999), format!("lugos-{}", "_".repeat(24)));
}

/// The transcription form of the reference's test, sent through the replaying transport.
fn transcription(language: &str) -> HttpRequest {
    let parts = [
        file("file", "audio.wav", "audio/wav", b"RIFF fake audio WAVE"),
        text("model", "whisper-large-v3"),
        text("language", language),
        text("response_format", "verbose_json"),
    ];
    let boundary = boundary(&|| 0.5);
    HttpRequest {
        method: "POST".to_owned(),
        url: "https://api.example.invalid/v1/audio/transcriptions".to_owned(),
        headers: vec![("content-type".to_owned(), content_type(&boundary))],
        body: encode_form(&parts, &boundary),
    }
}

/// FR-LANG45: given the reference's transcription parts, when their form is replayed against the
/// reference's cassette, then it matches part by part, and a changed part does not
#[test]
fn form_matches_the_reference_cassette() {
    let transport = Replay::new("transcription-segments");
    let response = block_on(transport.send(transcription("fr"))).expect("the cassette matches");
    assert_eq!(response.status, 200);
    let changed = block_on(transport.send(transcription("en")));
    let error = changed.expect_err("no cassette matches").to_string();
    assert!(error.contains("transcription-segments"), "{error}");
    assert!(error.contains("POST https://api.example.invalid/v1/audio/transcriptions"), "{error}");
}
