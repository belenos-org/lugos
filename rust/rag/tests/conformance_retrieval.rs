// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `conformance/fixtures/rag/retrieval.json`, reproduced (FR-LANG30, FR-LANG32). `setup` gives
//! the embedder's dimensions and the chunking; each indexing pass runs `index_documents` over its
//! documents on one memory vector port and holds its report and every `replace_document` write
//! (fingerprint, chunks, vectors); each query runs a retriever built from its options over that
//! port. Everything is compared in canonical JSON, byte for byte.

use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{BoxError, EmbeddingPort, VectorDocument, VectorHit, VectorPort, VectorQuery};
use lugos_rag::{
    ChunkOptions, IndexOptions, MandatoryFilter, RetrieveOptions, RetrieverOptions, SourceDocument,
    index_documents, retriever,
};
use lugos_testing::{MemoryVectorPort, canonical, hash_embedder};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// A memory vector port that records each replacement in the reference's JSON form.
#[derive(Default)]
struct Recording {
    port: MemoryVectorPort,
    writes: Mutex<Vec<Value>>,
}

impl VectorPort for Recording {
    fn replace_document(&self, document: VectorDocument) -> BoxFuture<'_, Result<(), BoxError>> {
        let chunks: Vec<Value> = document
            .chunks
            .iter()
            .map(|chunk| {
                json!({
                    "id": chunk.id, "documentId": chunk.document_id, "content": chunk.content,
                    "metadata": chunk.metadata, "vector": chunk.vector,
                })
            })
            .collect();
        let write = json!({
            "documentId": document.document_id, "fingerprint": document.fingerprint, "chunks": chunks,
        });
        self.writes.lock().expect("unpoisoned").push(write);
        self.port.replace_document(document)
    }

    fn fingerprint<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        self.port.fingerprint(id)
    }

    fn delete_document<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        self.port.delete_document(id)
    }

    fn query(&self, query: VectorQuery) -> BoxFuture<'_, Result<Vec<VectorHit>, BoxError>> {
        self.port.query(query)
    }
}

fn parse(text: &Value) -> Value {
    serde_json::from_str(text.as_str().expect("a JSON text")).expect("JSON")
}

/// FR-LANG32: given conformance/fixtures/rag/retrieval.json, when its two indexing passes and
/// five retrievals run on one memory vector port, then every report, write (fingerprints and
/// vectors included) and retrieval equals the fixture's canonical text
#[test]
fn the_retrieval_fixture() {
    let path =
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../conformance/fixtures/rag/retrieval.json");
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    let fixture: Value = serde_json::from_str(&text).expect("JSON");
    let setup = parse(&fixture["setup"]);
    let dimensions =
        usize::try_from(setup["dimensions"].as_u64().expect("dimensions")).expect("small");
    let embedder: Arc<dyn EmbeddingPort> = Arc::new(hash_embedder(dimensions).expect("valid"));
    let size = |key: &str| {
        usize::try_from(setup["chunking"][key].as_u64().expect("a size")).expect("small")
    };
    let chunking = ChunkOptions { size: size("size"), overlap: size("overlap") };
    let vectors = Arc::new(Recording::default());

    let passes = fixture["indexing"].as_array().expect("indexing passes");
    assert_eq!(passes.len(), 2);
    for pass in passes {
        vectors.writes.lock().expect("unpoisoned").clear();
        let mut options = IndexOptions::new(embedder.clone(), vectors.clone(), chunking);
        for value in parse(&pass["documents"]).as_array().expect("documents") {
            let id = value["documentId"].as_str().expect("an id");
            let mut document = SourceDocument::new(id, value["text"].as_str().expect("a text"));
            if let Some(metadata) = value["metadata"].as_object() {
                document.metadata = metadata.clone();
            }
            options.documents.push(document);
        }
        let report = block_on(index_documents(options)).expect("indexed");
        let report = json!({ "indexed": report.indexed, "unchanged": report.unchanged });
        assert_eq!(canonical(&report), pass["report"].as_str().expect("a report"));
        let writes = Value::Array(vectors.writes.lock().expect("unpoisoned").clone());
        assert_eq!(canonical(&writes), pass["writes"].as_str().expect("writes"));
    }

    let queries = fixture["queries"].as_array().expect("queries");
    assert_eq!(queries.len(), 5);
    for case in queries {
        let options = parse(&case["retriever"]);
        let query = parse(&case["query"]);
        let mandatory =
            serde_json::from_value(options["mandatoryFilter"].clone()).expect("a filter");
        let top_k = usize::try_from(options["topK"].as_u64().expect("topK")).expect("small");
        let mut built = RetrieverOptions::<()>::new(
            embedder.clone(),
            vectors.clone(),
            MandatoryFilter::Fixed(mandatory),
            top_k,
        );
        built.min_similarity = options["minSimilarity"].as_f64();
        built.source_keys =
            serde_json::from_value(options["sourceKeys"].clone()).unwrap_or_default();
        let search = retriever(built).expect("valid");
        let mut retrieve = RetrieveOptions::default();
        retrieve.filter = serde_json::from_value(query["filter"].clone()).unwrap_or_default();
        let text = query["text"].as_str().expect("a text");
        let retrieval = block_on(search.retrieve(text, retrieve)).expect("retrieved");
        let actual = serde_json::to_value(&retrieval).expect("JSON");
        assert_eq!(canonical(&actual), case["result"].as_str().expect("a result"), "{text}");
    }
}
