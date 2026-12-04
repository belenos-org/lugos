// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The vector store port.

use super::BoxError;
use crate::domain::filter::Filter;
use futures::future::BoxFuture;
use serde_json::{Map, Value};

/// One stored chunk of a document, with its embedding.
#[derive(Debug, Clone, PartialEq)]
pub struct VectorRecord {
    /// The chunk's id.
    pub id: String,
    /// Its document's id.
    pub document_id: String,
    /// Its text.
    pub content: String,
    /// Its metadata, which filters match.
    pub metadata: Map<String, Value>,
    /// Its embedding.
    pub vector: Vec<f64>,
}

/// One query result; `similarity` is higher-is-better.
#[derive(Debug, Clone, PartialEq)]
pub struct VectorHit {
    /// The chunk's id.
    pub id: String,
    /// Its document's id.
    pub document_id: String,
    /// Its text.
    pub content: String,
    /// Its metadata.
    pub metadata: Map<String, Value>,
    /// How similar it is to the query.
    pub similarity: f64,
}

/// A document's chunks, replacing its old ones.
#[derive(Debug, Clone, PartialEq)]
pub struct VectorDocument {
    /// The document's id.
    pub document_id: String,
    /// The fingerprint of its source, so that an unchanged document is skipped.
    pub fingerprint: String,
    /// Its chunks.
    pub chunks: Vec<VectorRecord>,
}

/// A similarity query.
#[derive(Debug, Clone, PartialEq)]
pub struct VectorQuery {
    /// The query's embedding.
    pub vector: Vec<f64>,
    /// How many hits at most.
    pub top_k: usize,
    /// The clauses every hit's metadata satisfies.
    pub filter: Filter,
}

/// A vector store, implemented by an adapter. `replace_document` is atomic: the document's old
/// chunks disappear and the new ones appear together. `query` returns only hits whose metadata
/// satisfies every clause of `filter`, as [`matches_filter`](crate::matches_filter) defines it.
pub trait VectorPort: Send + Sync {
    /// Replaces a document's chunks.
    fn replace_document(&self, document: VectorDocument) -> BoxFuture<'_, Result<(), BoxError>>;

    /// The fingerprint stored for a document, if any.
    fn fingerprint<'a>(
        &'a self,
        document_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, BoxError>>;

    /// Deletes a document's chunks.
    fn delete_document<'a>(&'a self, document_id: &'a str) -> BoxFuture<'a, Result<(), BoxError>>;

    /// The hits most similar to the query.
    fn query(&self, query: VectorQuery) -> BoxFuture<'_, Result<Vec<VectorHit>, BoxError>>;
}
