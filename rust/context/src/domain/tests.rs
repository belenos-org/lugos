// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The reference's JSON text of a request or a head: struct fields in their declared order and
//! numbers as `JSON.stringify` writes them. Every expected text was written by `JSON.stringify`.

use super::json::text;
use serde_json::json;

/// Numbers are written as ECMAScript writes the double: 1.0 as 1, 1e21 with its sign, negative
/// integers and fractions as they are
#[test]
fn numbers_are_written_as_ecmascript_writes_them() {
    assert_eq!(text(&json!([1.0, -2, 1e21, 0.5, 7])), "[1,-2,1e+21,0.5,7]");
}

/// A message keeps its fields in the reference's order, its role first
#[test]
fn a_message_keeps_the_references_field_order() {
    let message: lugos_core::Message = serde_json::from_value(
        json!({ "content": [{ "text": "Hi.", "type": "text" }], "role": "user" }),
    )
    .expect("a message");
    assert_eq!(
        text(&(None::<String>, [message])),
        r#"[null,[{"role":"user","content":[{"type":"text","text":"Hi."}]}]]"#
    );
}
