// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! SHA-256, written by hand, against the test vectors of FIPS 180-4 (the NIST examples for
//! SHA-256: one block, two blocks, the 896-bit message and a million `a`) and the empty text.

use super::hash::{request_text, sha256};
use lugos_core::ModelRequest;

/// The digests of the FIPS 180-4 examples and of the empty text, in lower-case hexadecimal.
#[test]
fn sha256_gives_the_fips_digests() {
    let million = "a".repeat(1_000_000);
    let cases = [
        ("", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
        ("abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
        (
            "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
        ),
        (
            "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu",
            "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1",
        ),
        (&million, "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"),
    ];
    for (text, digest) in cases {
        assert_eq!(sha256(text), digest, "{} bytes", text.len());
    }
}

/// The request text writes numbers as ECMAScript does: a whole double without a fraction, a
/// large one with its exponent sign, and a seed as a number.
#[test]
fn request_text_writes_numbers_as_ecmascript() {
    let mut request = ModelRequest::default();
    (request.temperature, request.max_output_tokens, request.seed) =
        (Some(1e21), Some(5), Some(-3));
    assert_eq!(
        request_text("p", &request),
        r#"["p",{"messages":[],"tools":[],"toolChoice":"auto","responseFormat":{"type":"text"},"maxOutputTokens":5,"temperature":1e+21,"seed":-3}]"#
    );
}
