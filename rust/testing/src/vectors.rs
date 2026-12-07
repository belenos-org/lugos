// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A deterministic embedder and an in-memory vector port for offline tests (ADR 0004, sections 3
//! and 6). Every sum is a loop of additions in index order, as the reference's `reduce`.

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{
    BoxError, EmbeddingPort, EmbeddingRequest, EmbeddingResponse, LugosError, VectorDocument,
    VectorHit, VectorPort, VectorQuery, VectorRecord, matches_filter,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::sync::{Mutex, MutexGuard, PoisonError};
use unicode_normalization::UnicodeNormalization;

/// An [`EmbeddingPort`] that hashes each token of a text into a bucket: see [`hash_embedder`].
#[derive(Debug, Clone)]
pub struct HashEmbedder {
    id: String,
    dimensions: usize,
    tokens: Regex,
}

/// An [`EmbeddingPort`] that hashes each token of a text into one of `dimensions` buckets, with a
/// sign taken from the hash, and L2-normalises the result. A token is a run of letters and digits
/// (the general categories `L*` and `N*`) of the text's NFKC form, lower-cased; its hash is
/// FNV-1a over its UTF-16 code units. Texts sharing tokens get close vectors, whatever their case
/// and punctuation; a text without tokens gets a zero vector. No model, no network: the same text
/// always gives the same vector. Its id is `hash:<dimensions>` unless [`HashEmbedder::with_id`]
/// says otherwise; a request's `dimensions` replaces `dimensions`.
///
/// # Errors
///
/// A `config_invalid` error when `dimensions` is 0.
pub fn hash_embedder(dimensions: usize) -> Result<HashEmbedder, LugosError> {
    if dimensions == 0 {
        return Err(LugosError::config(
            "hashEmbedder: dimensions must be a positive integer, not 0",
        ));
    }
    let tokens =
        Regex::new(r"[\p{L}\p{N}]+").map_err(|error| LugosError::config(error.to_string()))?;
    Ok(HashEmbedder { id: format!("hash:{dimensions}"), dimensions, tokens })
}

impl HashEmbedder {
    /// The same embedder with the id `id`.
    #[must_use]
    pub fn with_id(mut self, id: &str) -> Self {
        id.clone_into(&mut self.id);
        self
    }

    fn vector(&self, text: &str, size: usize, count: &mut u64) -> Vec<f64> {
        let mut vector = vec![0.0; size];
        // NFKC, lower case and the `L*` and `N*` categories follow the Unicode versions of these
        // crates and of the toolchain (divergence D-21).
        let folded = text.nfkc().collect::<String>().to_lowercase();
        for token in self.tokens.find_iter(&folded) {
            let hash = token.as_str().encode_utf16().fold(0x811c_9dc5_u32, |hash, unit| {
                (hash ^ u32::from(unit)).wrapping_mul(0x0100_0193)
            });
            let bucket = usize::try_from(hash).unwrap_or_default() % size;
            vector[bucket] += if hash & 0x8000_0000 == 0 { 1.0 } else { -1.0 };
            *count += 1;
        }
        let length = length_of(&vector);
        if length == 0.0 {
            vector
        } else {
            vector.into_iter().map(|value| value / length).collect()
        }
    }
}

/// The Euclidean length as a sum of squares and a square root, both exact IEEE 754 operations.
fn length_of(vector: &[f64]) -> f64 {
    vector.iter().fold(0.0, |sum, value| sum + value * value).sqrt()
}

impl EmbeddingPort for HashEmbedder {
    fn id(&self) -> &str {
        &self.id
    }

    fn embed(
        &self,
        request: EmbeddingRequest,
    ) -> BoxFuture<'_, Result<EmbeddingResponse, BoxError>> {
        let size = request
            .dimensions
            .map_or(self.dimensions, |asked| usize::try_from(asked).unwrap_or(usize::MAX));
        let mut count = 0;
        let embeddings = if size == 0 {
            request.values.iter().map(|_| Vec::new()).collect()
        } else {
            request.values.iter().map(|value| self.vector(value, size, &mut count)).collect()
        };
        future::ready(Ok(EmbeddingResponse { embeddings, input_tokens: Some(count) })).boxed()
    }
}

/// `list_documents`'s query: at most `limit` documents, after the opaque `cursor`. Start from
/// [`DocumentListQueryShape::new`] and assign fields.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[non_exhaustive]
pub struct DocumentListQueryShape {
    /// The most documents a page holds, from 1 to 1,000.
    pub limit: usize,
    /// The cursor of the page before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

impl DocumentListQueryShape {
    /// The first page of at most `limit` documents.
    #[must_use]
    pub fn new(limit: usize) -> Self {
        Self { limit, cursor: None }
    }
}

/// One listed document: its id and the fingerprint it was last stored with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedDocumentShape {
    /// The document's id.
    pub document_id: String,
    /// Its last stored fingerprint.
    pub fingerprint: String,
}

/// One page of `list_documents`, and the cursor of the next page unless it is the last.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct DocumentPageShape {
    /// The listed documents.
    pub items: Vec<ListedDocumentShape>,
    /// The next page's cursor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

/// A [`VectorPort`] that also lists its documents (ADR 0020, section 7). `lugos-rag` declares the
/// same trait, `ListableVectorPort`, with the same JSON forms, since this crate cannot depend on
/// it; a store implements both. `limit` is an integer from 1 to 1,000, another value is a
/// `config_invalid` error before any read; the cursor is opaque; the last page has none. Every
/// document present for the whole paging is listed exactly once, one deleted between two pages is
/// not listed, and the order is stable for unchanged documents.
pub trait ListableVectorPortShape: VectorPort {
    /// One page of documents with their fingerprints.
    fn list_documents(
        &self,
        query: DocumentListQueryShape,
    ) -> BoxFuture<'_, Result<DocumentPageShape, BoxError>>;
}

/// A [`VectorPort`] held in memory: see [`memory_vector_port`].
#[derive(Debug, Default)]
pub struct MemoryVectorPort {
    /// Each document's id, fingerprint and chunks, in the order they were first stored.
    documents: Mutex<Vec<(String, String, Vec<VectorRecord>)>>,
}

/// A [`VectorPort`] held in memory. `query` keeps the records whose metadata satisfies the
/// filter, as [`matches_filter`] defines it, scores them by cosine similarity (0 against a zero
/// vector), and returns at most `top_k`, by similarity descending, equal similarities by `id`
/// (compared as UTF-16 code units, as the reference compares strings). A query vector of another
/// size than a stored one is an error. It is a [`ListableVectorPortShape`] too: `list_documents`
/// lists in ascending order of document id by Unicode code point; the cursor is the last id
/// listed.
#[must_use]
pub fn memory_vector_port() -> MemoryVectorPort {
    MemoryVectorPort::default()
}

impl MemoryVectorPort {
    fn documents(&self) -> MutexGuard<'_, Vec<(String, String, Vec<VectorRecord>)>> {
        self.documents.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn cosine(a: &[f64], b: &[f64]) -> Result<f64, BoxError> {
    if a.len() != b.len() {
        let message = format!(
            "memoryVectorPort: a vector of {} dimensions, a query of {} dimensions",
            a.len(),
            b.len()
        );
        return Err(message.into());
    }
    let dot = a.iter().zip(b).fold(0.0, |sum, (x, y)| sum + x * y);
    let lengths = length_of(a) * length_of(b);
    Ok(if lengths == 0.0 { 0.0 } else { dot / lengths })
}

impl VectorPort for MemoryVectorPort {
    fn replace_document(&self, document: VectorDocument) -> BoxFuture<'_, Result<(), BoxError>> {
        let VectorDocument { document_id, fingerprint, chunks } = document;
        let mut documents = self.documents();
        match documents.iter_mut().find(|(id, ..)| *id == document_id) {
            Some(stored) => *stored = (document_id, fingerprint, chunks),
            None => documents.push((document_id, fingerprint, chunks)),
        }
        future::ready(Ok(())).boxed()
    }

    fn fingerprint<'a>(
        &'a self,
        document_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        let documents = self.documents();
        let found = documents.iter().find(|(id, ..)| id == document_id);
        future::ready(Ok(found.map(|(_, fingerprint, _)| fingerprint.clone()))).boxed()
    }

    fn delete_document<'a>(&'a self, document_id: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        self.documents().retain(|(id, ..)| id != document_id);
        future::ready(Ok(())).boxed()
    }

    fn query(&self, query: VectorQuery) -> BoxFuture<'_, Result<Vec<VectorHit>, BoxError>> {
        let mut hits = Vec::new();
        for record in self.documents().iter().flat_map(|(.., chunks)| chunks) {
            if !matches_filter(&record.metadata, &query.filter) {
                continue;
            }
            let similarity = match cosine(&record.vector, &query.vector) {
                Ok(similarity) => similarity,
                Err(error) => return future::ready(Err(error)).boxed(),
            };
            hits.push(VectorHit {
                id: record.id.clone(),
                document_id: record.document_id.clone(),
                content: record.content.clone(),
                metadata: record.metadata.clone(),
                similarity,
            });
        }
        hits.sort_by(|a, b| {
            let by_similarity = b.similarity.partial_cmp(&a.similarity).unwrap_or(Ordering::Equal);
            by_similarity.then_with(|| a.id.encode_utf16().cmp(b.id.encode_utf16()))
        });
        hits.truncate(query.top_k);
        future::ready(Ok(hits)).boxed()
    }
}

impl ListableVectorPortShape for MemoryVectorPort {
    fn list_documents(
        &self,
        query: DocumentListQueryShape,
    ) -> BoxFuture<'_, Result<DocumentPageShape, BoxError>> {
        if !(1..=1_000).contains(&query.limit) {
            let error =
                LugosError::config("memoryVectorPort: `limit` is an integer from 1 to 1,000");
            return future::ready(Err(error.into())).boxed();
        }
        // `String`'s order is that of UTF-8 bytes, which is the order of code points.
        let mut after: Vec<ListedDocumentShape> = self
            .documents()
            .iter()
            .filter(|(id, ..)| query.cursor.as_ref().is_none_or(|cursor| id > cursor))
            .map(|(id, fingerprint, _)| ListedDocumentShape {
                document_id: id.clone(),
                fingerprint: fingerprint.clone(),
            })
            .collect();
        after.sort_by(|a, b| a.document_id.cmp(&b.document_id));
        let more = after.len() > query.limit;
        after.truncate(query.limit);
        let cursor = more.then(|| after.last().map(|last| last.document_id.clone())).flatten();
        future::ready(Ok(DocumentPageShape { items: after, cursor })).boxed()
    }
}
