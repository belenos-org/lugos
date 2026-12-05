// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `hash_embedder` against `conformance/fixtures/rag/hash-embedder.json` (FR-LANG30, FR-LANG32).
//! Each case is what the reference's `hashEmbedder({ dimensions })` returns for its request:
//! texts with case, punctuation, accents, compatibility characters, digits, other scripts and
//! none, so the tokens (NFKC, runs of letters and digits), the FNV-1a hash over UTF-16 code units
//! and the normalisation are pinned, byte for byte in canonical JSON.

use futures::executor::block_on;
use lugos_core::{EmbeddingPort, EmbeddingRequest};
use lugos_testing::{canonical, hash_embedder};
use serde_json::{Value, json};

/// FR-LANG32: given conformance/fixtures/rag/hash-embedder.json, when hash_embedder embeds each
/// case's request, then the canonical text of its dimensions, request, embeddings and usage
/// equals the case's, byte for byte
#[test]
fn every_hash_embedder_case() {
    let path =
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../conformance/fixtures/rag/hash-embedder.json");
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    let fixture: Value = serde_json::from_str(&text).expect("the fixture is JSON");
    let cases = fixture["cases"].as_array().expect("cases is an array");
    assert_eq!(cases.len(), 10);
    for case in cases {
        let expected = case["json"].as_str().expect("a case has its text");
        let parsed: Value = serde_json::from_str(expected).expect("the case's text is JSON");
        let dimensions = parsed["dimensions"].as_u64().expect("dimensions");
        let mut request = EmbeddingRequest::default();
        request.values =
            serde_json::from_value(parsed["request"]["values"].clone()).expect("values");
        request.dimensions = parsed["request"]["dimensions"].as_u64();
        let embedder = hash_embedder(usize::try_from(dimensions).expect("small")).expect("valid");
        let response = block_on(embedder.embed(request)).expect("embedded");
        let actual = json!({
            "dimensions": dimensions,
            "request": parsed["request"],
            "embeddings": response.embeddings,
            "usage": { "inputTokens": response.input_tokens },
        });
        assert_eq!(canonical(&actual), expected, "case {:?}", case["name"]);
    }
}
