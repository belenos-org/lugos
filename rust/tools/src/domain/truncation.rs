// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The result size cap (ADR 0004, section 2): a result whose JSON text is too large becomes a
//! valid JSON replacement whose serialized form stays within the cap.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What replaces a result whose JSON text exceeds `max_result_bytes`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TruncatedResult {
    /// Always `true`.
    pub truncated: bool,
    /// The UTF-8 byte length of the result's JSON text.
    pub original_bytes: u64,
    /// A prefix of the result's JSON text that never splits a character.
    pub preview: String,
}

/// The largest integer a JSON number of the reference holds exactly: the longest `originalBytes`.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

fn replacement(original_bytes: u64, preview: &str) -> TruncatedResult {
    TruncatedResult { truncated: true, original_bytes, preview: preview.to_owned() }
}

fn serialized_length(result: &TruncatedResult) -> usize {
    serde_json::to_string(result).map_or(usize::MAX, |text| text.len())
}

/// The smallest valid `max_result_bytes`: the serialized replacement with an empty preview and
/// the longest `originalBytes` a result can have, so every replacement fits the cap.
pub fn minimum_result_bytes() -> usize {
    serialized_length(&replacement(MAX_SAFE_INTEGER, ""))
}

/// The replacement of `json`, whose preview is the longest prefix that keeps the serialized
/// replacement within `max_bytes` (at least [`minimum_result_bytes`]). Escapes count at their
/// serialized size, so quote- and backslash-heavy text is covered.
pub fn truncate(json: &str, max_bytes: usize) -> Value {
    let original = json.len() as u64;
    let fits = |end: &usize| serialized_length(&replacement(original, &json[..*end])) <= max_bytes;
    // A preview costs at least its raw bytes: the room an empty preview leaves bounds the search.
    let room = max_bytes.saturating_sub(serialized_length(&replacement(original, "")));
    let ends: Vec<usize> = json
        .char_indices()
        .map(|(at, _)| at)
        .chain([json.len()])
        .take_while(|end| *end <= room)
        .collect();
    let end = ends.partition_point(fits).checked_sub(1).map_or(0, |last| ends[last]);
    serde_json::to_value(replacement(original, &json[..end])).unwrap_or(Value::Null)
}
