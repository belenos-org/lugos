// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The hand-written base64 encoder against the test vectors of RFC 4648, section 10.

use lugos_provider_http::internal::{base64, base64url};

/// FR-LANG45: given the RFC 4648 test vectors, when they are encoded in base64, then each gives
/// the RFC's text, padding included
#[test]
fn rfc_4648_vectors() {
    let vectors = [
        ("", ""),
        ("f", "Zg=="),
        ("fo", "Zm8="),
        ("foo", "Zm9v"),
        ("foob", "Zm9vYg=="),
        ("fooba", "Zm9vYmE="),
        ("foobar", "Zm9vYmFy"),
    ];
    for (input, expected) in vectors {
        assert_eq!(base64(input.as_bytes()), expected, "base64({input:?})");
    }
}

/// The two alphabets differ in their last two characters, and base64url has no padding
#[test]
fn url_safe_alphabet_without_padding() {
    // 0xfb 0xff: the six-bit groups 62, 63 and 60 (RFC 4648, table 1 and table 2).
    assert_eq!(base64(&[0xfb, 0xff]), "+/8=");
    assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
    assert_eq!(base64url(b"foobar"), "Zm9vYmFy");
    assert_eq!(base64url(b"f"), "Zg");
    assert_eq!(base64(&[0, 16, 131, 16, 81, 135]), "ABCDEFGH");
}
