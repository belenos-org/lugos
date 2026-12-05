// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/search-documents-without-an-embedding-model.test.ts
//!
//! Task: test retrieval offline, with `hash_embedder` in place of an embedding model and
//! `memory_vector_port` in place of a vector database. `hash_embedder` captures shared words, not
//! meaning: it makes retrieval tests deterministic, not good. The vector port contract that
//! `memory_vector_port` passes is in `usage_check_a_vector_port_with_the_contract.rs`.

use futures::executor::block_on;
use lugos_core::{
    EmbeddingPort, EmbeddingRequest, ErrorCode, VectorDocument, VectorHit, VectorPort, VectorQuery,
    VectorRecord,
};
use lugos_testing::{hash_embedder, memory_vector_port};
use serde_json::{Map, json};

fn embed(embedder: &impl EmbeddingPort, values: &[&str], dimensions: Option<u64>) -> Vec<Vec<f64>> {
    let mut request = EmbeddingRequest::default();
    request.values = values.iter().map(|value| (*value).to_owned()).collect();
    request.dimensions = dimensions;
    block_on(embedder.embed(request)).expect("embedded").embeddings
}

fn query(
    port: &impl VectorPort,
    vector: &[f64],
    top_k: usize,
    filter: serde_json::Value,
) -> Vec<VectorHit> {
    let filter = serde_json::from_value(filter).expect("a filter");
    let query = VectorQuery { vector: vector.to_vec(), top_k, filter };
    block_on(port.query(query)).expect("queried")
}

fn record(id: &str, content: &str, metadata: serde_json::Value, vector: Vec<f64>) -> VectorRecord {
    let metadata: Map<String, serde_json::Value> =
        serde_json::from_value(metadata).expect("an object");
    let document_id = id.split('#').next().unwrap_or(id).to_owned();
    VectorRecord { id: id.to_owned(), document_id, content: content.to_owned(), metadata, vector }
}

fn store(port: &impl VectorPort, document_id: &str, fingerprint: &str, chunks: Vec<VectorRecord>) {
    let document = VectorDocument {
        document_id: document_id.to_owned(),
        fingerprint: fingerprint.to_owned(),
        chunks,
    };
    block_on(port.replace_document(document)).expect("stored");
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).fold(0.0, |sum, (x, y)| sum + x * y)
}

/// A sum of squares and a square root are exact IEEE 754 operations, the same on every runtime.
fn length(vector: &[f64]) -> f64 {
    vector.iter().fold(0.0, |sum, value| sum + value * value).sqrt()
}

/// given a hashEmbedder and a memoryVectorPort, when published and draft chunks are stored and a
/// filtered query runs, then only the published chunk that shares the query words comes back,
/// without its vector
#[test]
fn only_the_published_chunk_sharing_the_words_comes_back() {
    let embedder = hash_embedder(64).expect("valid");
    let texts = ["Published: how to brew tea", "Draft: tea tasting notes", "Published: bikes"];
    let embeddings = embed(&embedder, &texts, None);

    let port = memory_vector_port();
    let chunks = texts
        .iter()
        .zip(embeddings)
        .enumerate()
        .map(|(index, (content, vector))| {
            let status = if content.starts_with("Draft") { "draft" } else { "published" };
            record(&format!("notes#{index}"), content, json!({ "status": status }), vector)
        })
        .collect();
    store(&port, "notes", "v1", chunks);
    let vector = embed(&embedder, &["brew tea"], None).remove(0);
    let hits = query(&port, &vector, 1, json!([{ "status": "published" }]));

    assert_eq!(hits.len(), 1);
    let hit = &hits[0];
    assert_eq!(
        (hit.id.as_str(), hit.document_id.as_str(), hit.content.as_str()),
        ("notes#0", "notes", "Published: how to brew tea")
    );
    assert_eq!(serde_json::Value::Object(hit.metadata.clone()), json!({ "status": "published" }));
    assert_eq!(block_on(port.fingerprint("notes")).expect("read"), Some("v1".to_owned()));
    // top_k 0 returns nothing.
    assert_eq!(query(&port, &vector, 0, json!([])), []);
}

/// given hashEmbedder, when it embeds texts, then each vector has the given size and length 1, is
/// the same on every run, and texts sharing words are close whatever their case and punctuation
#[test]
fn vectors_have_the_size_and_length_one() {
    let embedder = hash_embedder(256).expect("valid");
    assert_eq!(embedder.id(), "hash:256");
    let values =
        ["Published articles about cats", "published ARTICLES, about cats!", "quantum flux"];
    let mut request = EmbeddingRequest::default();
    request.values = values.iter().map(|value| (*value).to_owned()).collect();
    let first = block_on(embedder.embed(request.clone())).expect("embedded");
    let other = hash_embedder(256).expect("valid").with_id("hash:other");
    let again = block_on(other.embed(request)).expect("embedded");

    assert_eq!(first.embeddings, again.embeddings);
    for vector in &first.embeddings {
        assert_eq!(vector.len(), 256);
        assert!((length(vector) - 1.0).abs() < 1e-10);
    }
    assert_eq!(first.input_tokens, Some(10));
    let [a, b, c] = [&first.embeddings[0], &first.embeddings[1], &first.embeddings[2]];
    assert!((dot(a, b) - 1.0).abs() < 1e-10);
    assert!(dot(a, c) < 0.5);
}

/// given hashEmbedder, when a request asks for other dimensions or holds no word, then it honours
/// the dimensions and gives a zero vector, which every stored chunk scores 0 against
#[test]
fn other_dimensions_and_a_zero_vector() {
    let embedder = hash_embedder(8).expect("valid");
    let embeddings = embed(&embedder, &["  ?! "], Some(4));
    assert_eq!(embeddings, [[0.0, 0.0, 0.0, 0.0]]);

    let port = memory_vector_port();
    store(&port, "a", "f", vec![record("a#0", "a", json!({}), vec![1.0, 0.0, 0.0, 0.0])]);
    let hits = query(&port, &embeddings[0], 1, json!([]));
    assert_eq!(
        hits,
        [VectorHit {
            id: "a#0".to_owned(),
            document_id: "a".to_owned(),
            content: "a".to_owned(),
            metadata: Map::new(),
            similarity: 0.0,
        }]
    );
}

/// Regression: 2cffbef (Math.hypot gave other last digits on Bun and Node): given
/// memoryVectorPort, when it scores, then similarity is the cosine computed with plain
/// arithmetic, so Bun and Node give the same digits
#[test]
fn similarity_is_the_plain_cosine() {
    // Words weighted 1, 2 or 3 times: the text's vector is the normalised weighted sum of each
    // word's vector, with every length computed as a sum of squares and a square root.
    let embedder = hash_embedder(5).expect("valid");
    let words: Vec<&str> =
        "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu".split(' ').collect();
    let text = words
        .iter()
        .enumerate()
        .flat_map(|(index, word)| std::iter::repeat_n(*word, index % 3 + 1))
        .collect::<Vec<_>>()
        .join(" ");
    let single = embed(&embedder, &words, None);
    let mut raw = vec![0.0; 5];
    for (index, vector) in single.iter().enumerate() {
        for (at, value) in vector.iter().enumerate() {
            raw[at] += value * f64::from(u32::try_from(index % 3 + 1).expect("small"));
        }
    }
    let vector = embed(&embedder, &[&text], None).remove(0);
    let norm = length(&raw);
    assert_eq!(vector, raw.iter().map(|value| value / norm).collect::<Vec<_>>());

    // [0, 0, 3, 1, 2] is a vector whose Math.hypot differs from that in the last digit.
    let v = vec![0.0, 0.0, 3.0, 1.0, 2.0];
    let port = memory_vector_port();
    store(&port, "v", "f", vec![record("v", "v", json!({}), v.clone())]);
    let hits = query(&port, &v, 1, json!([]));
    assert_eq!(hits[0].similarity, 14.0 / (length(&v) * length(&v)));
}

/// given the errors a user meets, when dimensions are not a positive integer, a query vector has
/// another size, or the signal is aborted, then each fails with a clear error
///
/// A fractional size does not type-check (`dimensions` is a `usize`, divergence D-10), and an
/// embedding request carries no signal: Rust drops an aborted embedding (divergence D-3).
#[test]
fn the_errors_a_user_meets() {
    let error = hash_embedder(0).expect_err("0 is refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);

    let port = memory_vector_port();
    store(&port, "a", "f", vec![record("a#0", "a", json!({}), vec![1.0, 0.0])]);
    let query = VectorQuery { vector: vec![1.0, 0.0, 0.0], top_k: 1, filter: Vec::new() };
    let error = block_on(port.query(query)).expect_err("another size");
    assert!(error.to_string().contains("dimensions"), "{error}");
}
