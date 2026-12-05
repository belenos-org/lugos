// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/rag/test/usage/retrieve-passages.test.ts
//!
//! Task: retrieve the passages that answer a question, or abstain when none is relevant enough.
//! The first test indexes documents and retrieves from them with `memory_vector_port`; the others
//! use a vector store adapter that returns hits with chosen similarities, to show exactly which
//! passages a retrieval keeps. A Rust map has no inherited keys, so a source key such as
//! `toString` is simply missing. A `top_k` of 1.5 or NaN does not type-check (`usize`, divergence
//! D-10), and a retrieval carries no signal: an application stops it by dropping its future
//! (divergence D-3), so the reference's abort test has no counterpart.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    BoxError, EmbeddingPort, EmbeddingRequest, EmbeddingResponse, ErrorCode, VectorHit, VectorPort,
};
use lugos_rag::{
    ChunkOptions, IndexOptions, MandatoryFilter, Passage, Retrieval, RetrieveOptions, Retriever,
    RetrieverOptions, SourceDocument, index_documents, retriever,
};
use lugos_testing::{hash_embedder, memory_vector_port};
use serde_json::json;
use std::sync::Arc;
use support::{error_of, filter, hit, object, store_returning};

fn published() -> MandatoryFilter<()> {
    MandatoryFilter::Fixed(filter(json!([{ "status": "published" }])))
}

fn options(
    embedder: Arc<dyn EmbeddingPort>,
    vectors: Arc<dyn VectorPort>,
    top_k: usize,
) -> RetrieverOptions<()> {
    RetrieverOptions::new(embedder, vectors, published(), top_k)
}

fn retrieve(search: &Retriever<()>, query: &str) -> Retrieval {
    block_on(search.retrieve(query, RetrieveOptions::default())).expect("retrieved")
}

fn ids(retrieval: &Retrieval) -> Vec<&str> {
    retrieval.passages.iter().map(|passage| passage.id.as_str()).collect()
}

/// given three indexed articles, when the retriever is asked about one of them, then that article
/// comes first and up to topK passages come back with an empty source by default, or with the
/// heading of their section through sourceKeys; with a calibrated minSimilarity, only it passes,
/// and a question the articles cannot answer abstains
#[test]
fn the_article_asked_about_comes_first() {
    let embedder: Arc<dyn EmbeddingPort> = Arc::new(hash_embedder(256).expect("valid"));
    let vectors: Arc<dyn VectorPort> = Arc::new(memory_vector_port());
    let mut indexing = IndexOptions::new(
        embedder.clone(),
        vectors.clone(),
        ChunkOptions { size: 400, overlap: 40 },
    );
    for (id, text, owner) in [
        ("bread", "# Bread\n\nBread rises with yeast, flour and water.", "bakery"),
        ("tides", "# Tides\n\nTides follow the Moon and the Sun.", "harbour"),
        ("trains", "# Trains\n\nTrains leave the station every hour.", "railway"),
    ] {
        let mut document = SourceDocument::new(id, text);
        document.metadata = object(json!({ "status": "published", "owner": owner }));
        indexing.documents.push(document);
    }
    block_on(index_documents(indexing)).expect("indexed");
    // The mandatory filter is required, and an empty one is refused: every retrieval is
    // restricted to what the caller may read, even through a store that ignores filters
    // (usage_restrict_retrieval_with_a_mandatory_filter.rs shows it). Here, only published
    // articles.

    // No threshold: the best three, best first. No source keys: no metadata reaches the model.
    let all = retrieve(
        &retriever(options(embedder.clone(), vectors.clone(), 3)).expect("valid"),
        "What do the tides follow?",
    );
    let sources: Vec<_> = all.passages.iter().map(|p| (p.id.as_str(), p.source.clone())).collect();
    assert_eq!(
        sources,
        [
            ("tides#0", object(json!({}))),
            ("trains#0", object(json!({}))),
            ("bread#0", object(json!({})))
        ]
    );

    // index_documents stores each chunk's section heading as headingPath metadata: list it in
    // source_keys to give each passage the heading of its section.
    let mut headings = options(embedder.clone(), vectors.clone(), 1);
    headings.source_keys = vec!["headingPath".to_owned()];
    let first = retrieve(&retriever(headings).expect("valid"), "What do the tides follow?");
    assert_eq!(first.passages[0].source, object(json!({ "headingPath": ["Tides"] })));

    // Calibrated on the out-of-corpus question below: it scores 0.27 with this embedder.
    let mut calibrated = options(embedder, vectors, 3);
    calibrated.min_similarity = Some(0.35);
    let calibrated = retriever(calibrated).expect("valid");
    let tides = retrieve(&calibrated, "What do the tides follow?");
    let contents: Vec<&str> = tides.passages.iter().map(|p| p.content.as_str()).collect();
    assert_eq!(contents, ["Tides follow the Moon and the Sun."]);
    assert_eq!(
        retrieve(&calibrated, "Which colour is the office cat?"),
        Retrieval { abstain: true, passages: Vec::new() }
    );
}

fn calibrated(hits: Vec<VectorHit>) -> Retriever<()> {
    let embedder: Arc<dyn EmbeddingPort> = Arc::new(hash_embedder(8).expect("valid"));
    let mut options = options(embedder, store_returning(hits), 3);
    options.min_similarity = Some(0.8); // calibrated on questions the corpus cannot answer
    options.source_keys = vec!["title".to_owned()]; // the metadata the model may see; `owner` stays private
    retriever(options).expect("valid")
}

/// FR-R3: given a minSimilarity and hits above and below it, when the retriever runs, then below
/// it the result is { abstain: true, passages: [] }, otherwise passages in descending similarity,
/// at most topK, each with id, documentId, content, similarity and source
#[test]
fn passages_above_the_threshold_best_first() {
    let below = calibrated(vec![hit("d#0", 0.5), hit("f#0", 0.79)]);
    assert_eq!(
        retrieve(&below, "Who owns the moon?"),
        Retrieval { abstain: true, passages: Vec::new() }
    );

    let exactly = calibrated(vec![hit("g#0", 0.8)]);
    assert_eq!(ids(&retrieve(&exactly, "Anything?")), ["g#0"]);

    let similarities =
        [("b#0", 0.9), ("d#0", 0.5), ("a#0", 0.9), ("c#0", 0.95), ("e#0", 0.85), ("f#0", 0.79)];
    let mixed = calibrated(similarities.iter().map(|(id, s)| hit(id, *s)).collect());
    let retrieval = retrieve(&mixed, "Anything?");
    // The store's order does not matter: the same hits reversed give the same passages.
    let reversed = calibrated(similarities.iter().rev().map(|(id, s)| hit(id, *s)).collect());
    assert_eq!(ids(&retrieve(&reversed, "Anything?")), ["c#0", "a#0", "b#0"]);
    // Best first, equal similarities by id, at most top_k: e#0 (0.85) is the fourth and is left out.
    let passage = |id: &str, document_id: &str, similarity: f64| Passage {
        id: id.to_owned(),
        document_id: document_id.to_owned(),
        content: format!("Content of {id}."),
        similarity,
        source: object(json!({ "title": format!("Title of {id}") })),
    };
    assert_eq!(
        retrieval,
        Retrieval {
            abstain: false,
            passages: vec![
                passage("c#0", "c", 0.95),
                passage("a#0", "a", 0.9),
                passage("b#0", "b", 0.9)
            ],
        }
    );
    assert_eq!(
        serde_json::to_value(&retrieval.passages[0]).expect("JSON"),
        json!({ "id": "c#0", "documentId": "c", "content": "Content of c#0.", "similarity": 0.95, "source": { "title": "Title of c#0" } })
    );
}

/// An embedder that returns no embedding.
struct Silent;

impl EmbeddingPort for Silent {
    fn id(&self) -> &str {
        "silent"
    }

    fn embed(&self, _: EmbeddingRequest) -> BoxFuture<'_, Result<EmbeddingResponse, BoxError>> {
        future::ready(Ok(EmbeddingResponse::default())).boxed()
    }
}

/// given a topK that is not a positive integer or a minSimilarity that is not finite, when the
/// retriever is created, then LugosConfigError is thrown; given an embedder that returns no
/// embedding, when it retrieves, then it rejects with LugosError embedding_invalid
#[test]
fn invalid_options_and_a_missing_embedding() {
    let embedder: Arc<dyn EmbeddingPort> = Arc::new(hash_embedder(8).expect("valid"));
    let vectors = store_returning(Vec::new());
    let error = retriever(options(embedder.clone(), vectors.clone(), 0)).err().expect("top_k 0");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    for min_similarity in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut invalid = options(embedder.clone(), vectors.clone(), 3);
        invalid.min_similarity = Some(min_similarity);
        let error = retriever(invalid).err().expect("not finite");
        assert_eq!(error.code, ErrorCode::ConfigInvalid, "{min_similarity}");
    }

    let search = retriever(options(Arc::new(Silent), vectors, 3)).expect("valid");
    let error =
        block_on(search.retrieve("Anything?", RetrieveOptions::default())).expect_err("none");
    assert_eq!(error_of(&error).code.as_str(), "embedding_invalid");
}

/// given sourceKeys naming a key some passages lack and an inherited key, and a store that also
/// returns hits outside the mandatory filter, when the retriever runs, then those hits are dropped
/// and each source holds only the listed keys the passage itself has
#[test]
fn hits_outside_the_filter_are_dropped_and_sources_hold_listed_keys() {
    let with = |id: &str, similarity: f64, metadata: serde_json::Value| {
        let mut hit = hit(id, similarity);
        hit.metadata = object(metadata);
        hit
    };
    let vectors = store_returning(vec![
        with("a#0", 0.5, json!({ "status": "published", "title": "A", "secret": "s" })),
        with("b#0", 0.9, json!({ "status": "draft", "title": "B" })),
        with("c#0", 0.7, json!({ "title": "C" })),
        with("d#0", 0.6, json!({ "status": "published" })),
    ]);
    let mut options = options(Arc::new(hash_embedder(8).expect("valid")), vectors, 5);
    options.source_keys = ["title", "__proto__", "toString"].map(str::to_owned).to_vec();
    let search = retriever(options).expect("valid");

    let retrieval = retrieve(&search, "Anything?");

    let sources: Vec<_> =
        retrieval.passages.iter().map(|p| (p.id.as_str(), p.source.clone())).collect();
    assert_eq!(sources, [("d#0", object(json!({}))), ("a#0", object(json!({ "title": "A" })))]);
}
