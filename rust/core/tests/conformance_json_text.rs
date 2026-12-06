// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `json_text` writes a JSON value as the reference's `JSON.stringify` does: numbers as ECMAScript
//! writes them (integers through the double), strings as both escape them, and an object's
//! array-index keys first, in ascending numeric order. Every expected text below was written by
//! `JSON.stringify` in the reference's runtime (Bun), not by the code under test. A
//! `serde_json::Value` holds its other keys sorted (divergence D-9), so each object is given to
//! `JSON.stringify` with its other keys in that order.

use lugos_core::json_text;
use serde_json::{Value, json};

#[test]
fn numbers_are_written_as_ecmascript_writes_them() {
    let cases: [(Value, &str); 12] = [
        (json!(1.0), "1"),
        (json!(1e16), "10000000000000000"),
        (json!(1e21), "1e+21"),
        (json!(1e-7), "1e-7"),
        (json!(1.5e-6), "0.0000015"),
        (json!(123e-20), "1.23e-18"),
        (json!(-0.0), "0"),
        (json!(1_u64 << 60), "1152921504606847000"),
        (json!(-(1_i64 << 60)), "-1152921504606847000"),
        (json!(u64::MAX), "18446744073709552000"),
        (json!(0.1), "0.1"),
        (json!(1e300), "1e+300"),
    ];
    for (value, expected) in cases {
        assert_eq!(json_text(&value), expected, "{value:?}");
    }
}

#[test]
fn strings_are_escaped_as_json_stringify_escapes_them() {
    let value = json!("a\u{2028}\u{1f}\"\\\n\u{7f}é");
    assert_eq!(json_text(&value), "\"a\u{2028}\\u001f\\\"\\\\\\n\u{7f}é\"");
}

#[test]
fn array_index_keys_come_first_in_ascending_order() {
    let value = json!({
        "01": 0, "4294967295": 0, "a": [1.0, { "10": true, "2": null }], "b": 1, "10": "x", "2": "y"
    });
    assert_eq!(
        json_text(&value),
        r#"{"2":"y","10":"x","01":0,"4294967295":0,"a":[1,{"2":null,"10":true}],"b":1}"#
    );
}
