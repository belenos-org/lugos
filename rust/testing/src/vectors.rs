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
/// size than a stored one is an error.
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
