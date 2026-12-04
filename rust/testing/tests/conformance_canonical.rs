// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The Rust canonicalizer against the reference's canonical JSON cases (ADR 0018, section 3).

use lugos_testing::canonical;
use serde_json::{Value, json};

fn fixture() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../conformance/fixtures/jcs.json"
    );
    let text = std::fs::read_to_string(path).expect("conformance/fixtures/jcs.json is readable");
    serde_json::from_str(&text).expect("jcs.json is JSON")
}

/// FR-LANG3: given conformance/fixtures/jcs.json, when the Rust canonicalizer runs on every
/// input, then each output equals the case's canonical text byte for byte
#[test]
fn every_jcs_case() {
    let fixture = fixture();
    let cases = fixture["cases"].as_array().expect("cases is an array");
    assert!(cases.len() >= 19, "jcs.json has {} cases", cases.len());
    for case in cases {
        let name = case["name"].as_str().expect("a case has a name");
        let input = case["input"].as_str().expect("a case has an input");
        let expected = case["canonical"]
            .as_str()
            .expect("a case has a canonical text");
        let value: Value = serde_json::from_str(input).expect("the input is JSON");
        assert_eq!(canonical(&value), expected, "case {name:?}");
    }
}

/// Integers past 2^53 are written as the double JavaScript would hold, and literals as JSON.
#[test]
fn large_integers_and_literals() {
    assert_eq!(canonical(&json!(u64::MAX)), "18446744073709552000");
    assert_eq!(
        canonical(&json!(-9_007_199_254_740_993_i64)),
        "-9007199254740992"
    );
    assert_eq!(
        canonical(&json!([true, false, null, 2])),
        "[true,false,null,2]"
    );
    assert_eq!(canonical(&json!(1.5e300)), "1.5e+300");
    assert_eq!(canonical(&json!(-2.5e-7)), "-2.5e-7");
}
