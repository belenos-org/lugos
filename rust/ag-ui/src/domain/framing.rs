// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! SSE framing (ADR 0006, section 4): one event per frame. The JSON text escapes line breaks, so
//! no delta can split a frame.

use super::events::AguiEvent;
use lugos_core::json_text;

/// One Server-Sent Events frame: `data: `, the event's JSON text, then a blank line.
pub(crate) fn sse_frame(event: &AguiEvent) -> Vec<u8> {
    // An event holds strings, counts and JSON values only, so its JSON form always exists.
    let event = serde_json::to_value(event).unwrap_or_default();
    format!("data: {}\n\n", json_text(&event)).into_bytes()
}
