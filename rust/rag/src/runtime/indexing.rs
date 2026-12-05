// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Indexing that skips unchanged documents (ADR 0004, section 3): a document whose fingerprint is
//! unchanged is neither embedded nor written; a changed one is chunked, embedded whole and
//! replaced atomically.

use super::fingerprint::sha256;
use crate::domain::chunker::{ChunkOptions, check_chunk_options, chunk_markdown};
use crate::domain::document::{SourceDocument, fingerprint_source, normalize_text};
use lugos_core::{
    BoxError, EmbeddingPort, EmbeddingRequest, ErrorCode, LugosError, VectorDocument, VectorPort,
    VectorRecord,
};
use serde_json::Value;
use std::sync::Arc;

/// What to index, with what.
#[non_exhaustive]
pub struct IndexOptions {
    /// The embedding model.
    pub embedder: Arc<dyn EmbeddingPort>,
    /// The vector store.
    pub vectors: Arc<dyn VectorPort>,
    /// How documents are cut.
    pub chunking: ChunkOptions,
    /// The documents; none by default.
    pub documents: Vec<SourceDocument>,
}

impl IndexOptions {
    /// The options of an indexing with no document yet.
    pub fn new(
        embedder: Arc<dyn EmbeddingPort>,
        vectors: Arc<dyn VectorPort>,
        chunking: ChunkOptions,
    ) -> Self {
        Self { embedder, vectors, chunking, documents: Vec::new() }
    }
}

/// The ids of the documents that were indexed and of those left unchanged, in input order.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct IndexReport {
    /// The documents embedded and written.
    pub indexed: Vec<String>,
    /// The documents whose fingerprint was unchanged.
    pub unchanged: Vec<String>,
}

/// Indexes `options.documents` one after another. Each chunk gets the id `<documentId>#<index>`
/// and the document's metadata plus its `headingPath`. A document's text is read in NFC with LF
/// line endings, and its fingerprint is the SHA-256 of that text, the chunk options, the
/// embedding model's id and its metadata.
///
/// # Errors
///
/// A [`LugosError`] `config_invalid` for invalid chunk options, `embedding_invalid` when the
/// embedder returns a wrong count, and the errors of the embedder and the vector store.
pub async fn index_documents(options: IndexOptions) -> Result<IndexReport, BoxError> {
    let IndexOptions { embedder, vectors, chunking, documents } = options;
    check_chunk_options(chunking)?;
    let mut report = IndexReport::default();
    for source in documents {
        let document = SourceDocument { text: normalize_text(&source.text), ..source };
        let document_id = document.document_id.clone();
        let fingerprint = sha256(&fingerprint_source(&document, chunking, embedder.id()));
        if vectors.fingerprint(&document_id).await?.as_ref() == Some(&fingerprint) {
            report.unchanged.push(document_id);
            continue;
        }
        let chunks = chunk_markdown(&document.text, chunking)?;
        let mut request = EmbeddingRequest::default();
        request.values = chunks.iter().map(|chunk| chunk.content.clone()).collect();
        let embeddings =
            if chunks.is_empty() { Vec::new() } else { embedder.embed(request).await?.embeddings };
        if embeddings.len() != chunks.len() {
            let message = format!(
                "{} returned {} embeddings for {} chunks of {document_id}",
                embedder.id(),
                embeddings.len(),
                chunks.len()
            );
            return Err(LugosError::new(ErrorCode::EmbeddingInvalid, message).into());
        }
        let records =
            chunks.into_iter().zip(embeddings).enumerate().map(|(index, (chunk, vector))| {
                let mut metadata = document.metadata.clone();
                let path = chunk.heading_path.into_iter().map(Value::String).collect();
                metadata.insert("headingPath".to_owned(), Value::Array(path));
                VectorRecord {
                    id: format!("{document_id}#{index}"),
                    document_id: document_id.clone(),
                    content: chunk.content,
                    metadata,
                    vector,
                }
            });
        let chunks = records.collect();
        vectors
            .replace_document(VectorDocument {
                document_id: document_id.clone(),
                fingerprint,
                chunks,
            })
            .await?;
        report.indexed.push(document_id);
    }
    Ok(report)
}
