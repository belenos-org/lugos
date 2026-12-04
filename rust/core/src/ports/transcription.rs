// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The speech-to-text model port.

use super::BoxError;
use futures::future::BoxFuture;

/// What one transcription call sends: start from `TranscriptionRequest::default()` and assign
/// fields.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
#[non_exhaustive]
pub struct TranscriptionRequest {
    /// The audio bytes.
    pub audio: Vec<u8>,
    /// Their media type, such as `audio/wav`.
    pub media_type: String,
    /// The spoken language, when known.
    pub language: Option<String>,
}

/// A timed piece of a transcript, in seconds.
#[derive(Debug, Clone, PartialEq)]
pub struct TranscriptionSegment {
    /// Where it starts.
    pub start: f64,
    /// Where it ends.
    pub end: f64,
    /// Its text.
    pub text: String,
}

/// A transcript.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TranscriptionResponse {
    /// The whole text.
    pub text: String,
    /// Its timed pieces.
    pub segments: Vec<TranscriptionSegment>,
    /// The language detected.
    pub language: Option<String>,
}

/// A speech-to-text model, implemented by an adapter.
pub trait TranscriptionPort: Send + Sync {
    /// The model's id.
    fn id(&self) -> &str;

    /// Transcribes the request's audio.
    fn transcribe(
        &self,
        request: TranscriptionRequest,
    ) -> BoxFuture<'_, Result<TranscriptionResponse, BoxError>>;
}
