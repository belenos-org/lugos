// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Redaction of media messages (ADR 0025 §7): the caller's function reaches every text of a user
//! message and of tool content, and a media part, which it cannot scrub, passes unchanged. Ports
//! `packages/context/test/unit/media-redaction.test.ts` (M20), under `Ports: none` until the pin
//! moves (ADR 0026 §7).

use lugos_context::{RedactWhere, redact_messages};
use lugos_core::Message;
use serde_json::{Value, json};
use std::sync::Mutex;

const MARK: &str = "K-7731";

fn pixel() -> Value {
    json!({
        "type": "image", "mediaType": "image/png",
        "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    })
}

fn messages(user: &str, order: &str, scan: &str) -> Value {
    let pdf = json!({
        "type": "file", "mediaType": "application/pdf", "filename": format!("{MARK}.pdf"),
        "url": format!("https://files.example.test/{MARK}.pdf"),
    });
    json!([
        { "role": "user", "content": [{ "type": "text", "text": user }, pixel(), pdf] },
        {
            "role": "tool",
            "content": [{
                "type": "tool-result", "callId": "c1", "name": "scan", "kind": "content",
                "output": { "order": order },
                "content": [{ "type": "text", "text": scan }, pixel()],
            }],
        },
    ])
}

/// FR-MED12: given messages with text and media parts, a user message with an inline image and a
/// PDF by URL and a tool message with tool content holding a text part and an image, when
/// redactMessages runs, then each text is redacted, the tool content text as a tool result, and
/// each media part equals the input
#[test]
fn texts_are_redacted_and_media_parts_pass_unchanged() {
    let input: Vec<Message> = serde_json::from_value(messages(
        &format!("Read {MARK}."),
        MARK,
        &format!("Scan of {MARK}."),
    ))
    .expect("messages");
    let places = Mutex::new(Vec::new());
    let redact = |text: &str, place: RedactWhere| {
        places.lock().expect("unpoisoned").push((text.to_owned(), place));
        text.replace(MARK, "[id]")
    };

    let redacted = redact_messages(&input, &redact);

    assert_eq!(
        serde_json::to_value(redacted).expect("JSON"),
        messages("Read [id].", "[id]", "Scan of [id].")
    );
    assert_eq!(
        places.into_inner().expect("unpoisoned"),
        vec![
            (format!("Read {MARK}."), RedactWhere::User),
            (MARK.to_owned(), RedactWhere::ToolResult),
            (format!("Scan of {MARK}."), RedactWhere::ToolResult),
        ]
    );
}
