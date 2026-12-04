// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A transcription request as a multipart form, and the `verbose_json` response as a transcript.

use crate::mapping::errors::{ProviderError, ProviderErrorCode};
use lugos_core::{TranscriptionRequest, TranscriptionResponse, TranscriptionSegment};
use serde_json::Value;

/// A part of the form, before encoding: a text field (`None` for the file), or the file.
pub(crate) type Field = (&'static str, Option<String>);

/// The file name sent for `media_type`: `audio.<extension>`, since endpoints read the format
/// from the extension. The extension is the subtype without `x-`, except `mpeg` (mp3) and `wave`
/// (wav).
pub(crate) fn file_name_of(media_type: &str) -> String {
    let span = |text: &str| {
        text.find(|c: char| !(c.is_ascii_alphanumeric() || "_.+-".contains(c)))
            .unwrap_or(text.len())
    };
    let lower = media_type.trim().to_lowercase();
    let subtype = lower.split_once('/').and_then(|(kind, rest)| {
        let rest = rest.strip_prefix("x-").filter(|rest| span(rest) > 0).unwrap_or(rest);
        (!kind.is_empty() && span(kind) == kind.len() && span(rest) > 0)
            .then(|| rest[..span(rest)].to_owned())
    });
    match subtype.as_deref() {
        None => "audio".to_owned(),
        Some("mpeg") => "audio.mp3".to_owned(),
        Some("wave") => "audio.wav".to_owned(),
        Some(subtype) => format!("audio.{subtype}"),
    }
}

/// The fields of the form for `model_id`, in order: `file`, `model`, `language` when set, and
/// `response_format`, always `verbose_json` so that segments come back when the endpoint has
/// them.
pub(crate) fn transcription_fields(model_id: &str, request: &TranscriptionRequest) -> Vec<Field> {
    let mut fields = vec![("file", None), ("model", Some(model_id.to_owned()))];
    if let Some(language) = &request.language {
        fields.push(("language", Some(language.clone())));
    }
    fields.push(("response_format", Some("verbose_json".to_owned())));
    fields
}

fn segment_of(value: &Value) -> Option<TranscriptionSegment> {
    let (start, end, text) =
        (value["start"].as_f64()?, value["end"].as_f64()?, value["text"].as_str()?);
    Some(TranscriptionSegment { start, end, text: text.to_owned() })
}

/// The transcript of a 2xx response body: `text`, `language` when sent, and the start, end and
/// text of each segment, or no segments when none are returned. A [`ProviderError`] without a
/// text or with a malformed segment.
pub(crate) fn transcription_response_of(
    status: u16,
    value: &Value,
) -> Result<TranscriptionResponse, ProviderError> {
    let invalid = |reason: &str| {
        let message = format!("Invalid transcription response: {reason}");
        ProviderError::new(ProviderErrorCode::ProviderError, status, message)
    };
    let text = value["text"].as_str().ok_or_else(|| invalid("no text"))?;
    let raw = value["segments"].as_array().map_or(&[][..], Vec::as_slice);
    let segments: Option<Vec<TranscriptionSegment>> = raw.iter().map(segment_of).collect();
    let segments = segments.ok_or_else(|| invalid("a segment lacks start, end or text"))?;
    let language =
        value["language"].as_str().filter(|language| !language.is_empty()).map(str::to_owned);
    Ok(TranscriptionResponse { text: text.to_owned(), segments, language })
}
