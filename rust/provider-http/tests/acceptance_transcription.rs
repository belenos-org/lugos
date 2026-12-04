// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/transcription.test.ts
//!
//! FR-P8: transcription over a hand-written cassette of the OpenAI-compatible wire format, whose
//! multipart request body `record_replay` matches part by part: a request is answered only when
//! its file (name, media type, size and digest) and its fields match.

mod support;

use futures::executor::block_on;
use lugos_core::{TranscriptionRequest, TranscriptionResponse, TranscriptionSegment};
use lugos_provider_http::resolvable;
use std::sync::Arc;
use support::{BASE_URL, Replay, header_of, provider_with};

const MODEL_ID: &str = "whisper-large-v3";

/// FR-P8: given a transcription cassette, when transcribe runs, then a multipart body with file,
/// model and language is sent, and the text and the returned segments come out
#[test]
fn transcription_with_segments() {
    let replay = Replay::new("transcription-segments");
    let model = provider_with(Arc::new(replay.clone()), |config| {
        config.name = "scaleway".to_owned();
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
    })
    .transcription(MODEL_ID, Default::default())
    .expect("a transcription model");

    let mut request = TranscriptionRequest::default();
    request.audio = b"RIFF fake audio WAVE".to_vec();
    request.media_type = "audio/wav".to_owned();
    request.language = Some("fr".to_owned());
    let response = block_on(model.transcribe(request)).expect("a transcript");

    assert_eq!(model.id(), format!("scaleway:{MODEL_ID}"));
    let sent = replay.requests();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].url, format!("{BASE_URL}/audio/transcriptions"));
    let content_type = header_of(&sent[0], "content-type").unwrap_or_default();
    assert!(content_type.starts_with("multipart/form-data; boundary="), "{content_type}");
    let segment = |start: f64, end: f64, text: &str| TranscriptionSegment {
        start,
        end,
        text: text.to_owned(),
    };
    assert_eq!(
        response,
        TranscriptionResponse {
            text: "Bonjour. Comment allez-vous ?".to_owned(),
            segments: vec![
                segment(0.0, 1.2, "Bonjour."),
                segment(1.2, 3.04, "Comment allez-vous ?")
            ],
            language: Some("french".to_owned()),
        }
    );
}
