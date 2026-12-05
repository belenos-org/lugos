// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/rag/test/usage/index-documents.test.ts
//!
//! Task: index documents into your vector store, and index them again when they change. These
//! tests show what is re-embedded, what each stored chunk holds, and how indexing fails. An
//! embedding request carries no signal in Rust: an application stops indexing by dropping its
//! future (divergence D-3), so the reference's abort test has no counterpart.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    BoxError, EmbeddingPort, EmbeddingRequest, EmbeddingResponse, ErrorCode, VectorDocument,
    VectorHit, VectorPort, VectorQuery,
};
use lugos_rag::{
    ChunkOptions, IndexOptions, IndexReport, SourceDocument, chunk_markdown, index_documents,
};
use lugos_testing::{HashEmbedder, MemoryVectorPort, hash_embedder, memory_vector_port};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{embed, error_of, object, query};
use unicode_normalization::UnicodeNormalization;

/// The embedding model, wrapped to record the values of each embedding call.
struct Recording {
    model: HashEmbedder,
    embedded: Mutex<Vec<Vec<String>>>,
}

impl EmbeddingPort for Recording {
    fn id(&self) -> &str {
        self.model.id()
    }

    fn embed(
        &self,
        request: EmbeddingRequest,
    ) -> BoxFuture<'_, Result<EmbeddingResponse, BoxError>> {
        self.embedded.lock().expect("unpoisoned").push(request.values.clone());
        self.model.embed(request)
    }
}

/// The vector store, wrapped to record the ids each replacement writes.
struct Written {
    store: Arc<MemoryVectorPort>,
    written: Mutex<Vec<(String, Vec<String>)>>,
}

impl VectorPort for Written {
    fn replace_document(&self, document: VectorDocument) -> BoxFuture<'_, Result<(), BoxError>> {
        let ids = document.chunks.iter().map(|chunk| chunk.id.clone()).collect();
        self.written.lock().expect("unpoisoned").push((document.document_id.clone(), ids));
        self.store.replace_document(document)
    }

    fn fingerprint<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        self.store.fingerprint(id)
    }

    fn delete_document<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        self.store.delete_document(id)
    }

    fn query(&self, query: VectorQuery) -> BoxFuture<'_, Result<Vec<VectorHit>, BoxError>> {
        self.store.query(query)
    }
}

fn report(indexed: &[&str], unchanged: &[&str]) -> IndexReport {
    let names = |items: &[&str]| items.iter().map(|item| (*item).to_owned()).collect();
    IndexReport { indexed: names(indexed), unchanged: names(unchanged) }
}

fn index(
    embedder: Arc<dyn EmbeddingPort>,
    vectors: Arc<dyn VectorPort>,
    chunking: ChunkOptions,
    documents: Vec<SourceDocument>,
) -> Result<IndexReport, BoxError> {
    let mut options = IndexOptions::new(embedder, vectors, chunking);
    options.documents = documents;
    block_on(index_documents(options))
}

/// FR-R5: given an indexed document, when it is indexed again unchanged and then changed, then
/// unchanged makes 0 embedding calls and no write, and changed is re-embedded and replaced
/// atomically with ids <documentId>#<index>
#[test]
fn unchanged_documents_are_skipped_and_changed_ones_replaced() {
    let model = hash_embedder(64).expect("valid");
    let embedder = Arc::new(Recording { model: model.clone(), embedded: Mutex::default() });
    let store = Arc::new(memory_vector_port());
    let vectors = Arc::new(Written { store: Arc::clone(&store), written: Mutex::default() });
    let chunking = ChunkOptions { size: 60, overlap: 10 };
    let text = "# Café\n\nWe open at eight and serve breakfast until eleven, every day of the week.\n\n\
                ## Menu\n\nCoffee, tea, croissants and a soup of the day.";
    let run = |text: &str| {
        let mut document = SourceDocument::new("cafe", text);
        document.metadata = object(json!({ "status": "published" }));
        index(embedder.clone(), vectors.clone(), chunking, vec![document]).expect("indexed")
    };

    assert_eq!(run(text), report(&["cafe"], &[]));
    embedder.embedded.lock().expect("unpoisoned").clear();
    vectors.written.lock().expect("unpoisoned").clear();

    // The same text saved by another editor: decomposed accents and Windows line endings.
    let edited = text.nfd().collect::<String>().replace('\n', "\r\n");
    assert_eq!(run(&edited), report(&[], &["cafe"]));
    assert!(embedder.embedded.lock().expect("unpoisoned").is_empty());
    assert!(vectors.written.lock().expect("unpoisoned").is_empty());

    let changed = format!("{text}\n\n## Hours\n\nClosed on public holidays.");
    assert_eq!(run(&changed), report(&["cafe"], &[]));
    let contents: Vec<String> =
        chunk_markdown(&changed, chunking).expect("valid").into_iter().map(|c| c.content).collect();
    // One embedding call for the whole document.
    assert_eq!(*embedder.embedded.lock().expect("unpoisoned"), [contents.clone()]);
    let ids = ["cafe#0", "cafe#1", "cafe#2", "cafe#3"].map(str::to_owned); // `<documentId>#<index>`
    assert_eq!(contents.len(), ids.len());
    // One atomic replacement.
    assert_eq!(*vectors.written.lock().expect("unpoisoned"), [("cafe".to_owned(), ids.to_vec())]);
    let vector = embed(&model, &["breakfast"]).remove(0);
    let mut stored: Vec<String> =
        query(store.as_ref(), vector, 100, Vec::new()).into_iter().map(|hit| hit.id).collect();
    stored.sort();
    assert_eq!(stored, ids);
}

/// given two indexed documents, when the corpus is indexed again with the first unchanged, the
/// second edited and a new third added, then the report lists the edited and new documents as
/// indexed and the first as unchanged, in input order
#[test]
fn the_report_lists_indexed_and_unchanged_documents_in_input_order() {
    let embedder: Arc<dyn EmbeddingPort> = Arc::new(hash_embedder(64).expect("valid"));
    let vectors: Arc<dyn VectorPort> = Arc::new(memory_vector_port());
    let chunking = ChunkOptions { size: 200, overlap: 20 };
    let faq = SourceDocument::new("faq", "# FAQ\n\nAsk us anything.");
    let hours = SourceDocument::new("hours", "# Hours\n\nOpen at eight.");
    let menu = SourceDocument::new("menu", "# Menu\n\nSoup of the day.");
    index(embedder.clone(), vectors.clone(), chunking, vec![faq.clone(), hours]).expect("indexed");

    let edited = SourceDocument::new("hours", "# Hours\n\nOpen at nine.");
    let result = index(embedder, vectors, chunking, vec![faq, edited, menu]).expect("indexed");

    assert_eq!(result, report(&["hours", "menu"], &["faq"]));
}

/// given an indexed draft, when it is published, re-chunked with another size or embedded by
/// another model, then it is indexed again each time, and each stored chunk carries the document
/// metadata and its heading path, so a filter on the metadata finds it
#[test]
fn metadata_chunking_and_model_changes_index_again() {
    let model = hash_embedder(64).expect("valid");
    let embedder: Arc<dyn EmbeddingPort> = Arc::new(model.clone());
    let store = Arc::new(memory_vector_port());
    let vectors: Arc<dyn VectorPort> = store.clone();
    let chunking = ChunkOptions { size: 200, overlap: 20 };
    let mut draft = SourceDocument::new("tides", "# Tides\n\nTides follow the Moon.");
    draft.metadata =
        object(json!({ "status": "draft", "author": "ana", "review": [{ "by": "li", "at": 1 }] }));
    index(embedder.clone(), vectors.clone(), chunking, vec![draft.clone()]).expect("indexed");

    // The same metadata in another key order is the same document.
    let mut reordered = draft.clone();
    reordered.metadata =
        object(json!({ "review": [{ "at": 1, "by": "li" }], "author": "ana", "status": "draft" }));
    let again =
        index(embedder.clone(), vectors.clone(), chunking, vec![reordered]).expect("indexed");
    assert_eq!(again, report(&[], &["tides"]));

    let mut published = draft;
    published.metadata = object(json!({ "status": "published", "author": "ana" }));
    let result = index(embedder.clone(), vectors.clone(), chunking, vec![published.clone()]);
    assert_eq!(result.expect("indexed"), report(&["tides"], &[]));
    let vector = embed(&model, &["Moon"]).remove(0);
    let filter = support::filter(json!([{ "status": "published" }]));
    let hit = query(store.as_ref(), vector, 1, filter).remove(0);
    assert_eq!(
        (hit.id.as_str(), hit.document_id.as_str(), hit.content.as_str()),
        ("tides#0", "tides", "Tides follow the Moon.")
    );
    assert_eq!(
        hit.metadata,
        object(json!({ "status": "published", "author": "ana", "headingPath": ["Tides"] }))
    );

    let resized = ChunkOptions { size: 100, overlap: 20 };
    let result = index(embedder.clone(), vectors.clone(), resized, vec![published.clone()]);
    assert_eq!(result.expect("indexed"), report(&["tides"], &[]));
    let overlap = ChunkOptions { size: 100, overlap: 10 };
    let result = index(embedder, vectors.clone(), overlap, vec![published.clone()]);
    assert_eq!(result.expect("indexed").indexed, ["tides"]);

    let new_model: Arc<dyn EmbeddingPort> =
        Arc::new(hash_embedder(64).expect("valid").with_id("hash:64:v2"));
    let result = index(new_model, vectors, overlap, vec![published]);
    assert_eq!(result.expect("indexed"), report(&["tides"], &[]));
}

/// An embedder that returns `count` embeddings whatever it is asked.
struct Returning(usize, String);

impl EmbeddingPort for Returning {
    fn id(&self) -> &str {
        &self.1
    }

    fn embed(&self, _: EmbeddingRequest) -> BoxFuture<'_, Result<EmbeddingResponse, BoxError>> {
        let response =
            EmbeddingResponse { embeddings: vec![vec![1.0, 0.0]; self.0], input_tokens: None };
        future::ready(Ok(response)).boxed()
    }
}

fn returning(count: usize) -> Arc<dyn EmbeddingPort> {
    Arc::new(Returning(count, format!("returns-{count}")))
}

/// given an embedder that returns fewer or more embeddings than chunks, when documents are
/// indexed, then indexing rejects with LugosError embedding_invalid and writes nothing of the
/// document; invalid chunk options reject with LugosConfigError
#[test]
fn a_wrong_embedding_count_writes_nothing() {
    let vectors = Arc::new(memory_vector_port());
    let documents = vec![SourceDocument::new("faq", "One short paragraph.")];
    let chunking = ChunkOptions { size: 100, overlap: 0 };

    for embedder in [returning(0), returning(2)] {
        let error =
            index(embedder, vectors.clone(), chunking, documents.clone()).expect_err("wrong count");
        assert_eq!(error_of(&error).name(), "LugosError");
        assert_eq!(error_of(&error).code.as_str(), "embedding_invalid");
        assert_eq!(block_on(vectors.fingerprint("faq")).expect("read"), None);
    }

    let invalid = ChunkOptions { size: 100, overlap: 100 };
    let error = index(returning(1), vectors, invalid, documents).expect_err("invalid options");
    assert_eq!(error_of(&error).code, ErrorCode::ConfigInvalid);
}

/// given an indexed document whose text becomes empty, when it is indexed again, then its chunks
/// are replaced by none without an embedding call, and the store keeps its new fingerprint
#[test]
fn an_emptied_document_is_replaced_by_no_chunk() {
    let model = hash_embedder(16).expect("valid");
    let embedder = Arc::new(Recording { model: model.clone(), embedded: Mutex::default() });
    let store = Arc::new(memory_vector_port());
    let chunking = ChunkOptions { size: 100, overlap: 0 };
    let run = |text: &str| {
        let documents = vec![SourceDocument::new("faq", text)];
        index(embedder.clone(), store.clone(), chunking, documents).expect("indexed")
    };
    run("# FAQ\n\nAsk us anything.");
    let before = block_on(store.fingerprint("faq")).expect("read").expect("stored");
    // A SHA-256, in hexadecimal.
    assert!(
        before.len() == 64
            && before.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    );
    embedder.embedded.lock().expect("unpoisoned").clear();

    assert_eq!(run(""), report(&["faq"], &[]));

    assert!(embedder.embedded.lock().expect("unpoisoned").is_empty());
    let vector = embed(&model, &["anything"]).remove(0);
    assert_eq!(query(store.as_ref(), vector, 10, Vec::new()), []);
    assert_ne!(block_on(store.fingerprint("faq")).expect("read"), Some(before));
    assert_eq!(run(""), report(&[], &["faq"]));
}
