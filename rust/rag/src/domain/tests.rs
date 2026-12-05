// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Unit tests of the pure layer's crate-private parts: the text a fingerprint covers, written as
//! the reference's `JSON.stringify` writes it (expected texts written by Bun 1.4.5 from the
//! reference's `fingerprintSource`), and NFC with LF line endings.

use super::chunker::ChunkOptions;
use super::document::{SourceDocument, fingerprint_source, normalize_text};
use serde_json::json;

/// Keys sort by UTF-16 code units, array-index keys come first in numeric order, numbers are
/// written as ECMAScript writes them, and strings are escaped as `JSON.stringify` escapes them.
#[test]
fn the_fingerprint_text_is_json_stringify() {
    let mut document = SourceDocument::new("doc", "Tab\t\"quote\" \\ line\n\u{2028} é");
    document.metadata = serde_json::from_value(json!({
        "b": 1,
        "a": [1.5, 1e21, -0.000_001, 1e-7, { "z": null, "10": true, "2": "x" }],
        "é": "\u{7}\u{1f}\u{7f}",
        "😀": 1,
        "\u{e000}": 2,
    }))
    .expect("an object");

    let text = fingerprint_source(&document, ChunkOptions { size: 60, overlap: 10 }, "hash:64");

    assert_eq!(
        text,
        "[\"lugos.rag.v1\",\"Tab\\t\\\"quote\\\" \\\\ line\\n\u{2028} é\",60,10,\"hash:64\",{\"a\":[1.5,1e+21,-0.000001,1e-7,{\"2\":\"x\",\"10\":true,\"z\":null}],\"b\":1,\"é\":\"\\u0007\\u001f\u{7f}\",\"😀\":1,\"\u{e000}\":2}]"
    );
}

/// A document's text is read in NFC with LF line endings.
#[test]
fn normalized_text_is_nfc_with_lf() {
    assert_eq!(
        normalize_text("cafe\u{301}\r\nr\u{e9}sum\u{e9}\rend\n"),
        "caf\u{e9}\nr\u{e9}sum\u{e9}\nend\n"
    );
}
