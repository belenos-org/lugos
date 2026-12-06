// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What a document's fingerprint covers (ADR 0004, section 3): its normalized text, the chunker
//! options and the embedding model id, and also its metadata, so that a metadata change (a draft
//! published, a published article withdrawn) reaches the vector port.

use super::chunker::ChunkOptions;
use super::json::stringify;
use serde_json::{Map, Value, json};
use unicode_normalization::UnicodeNormalization;

/// A document to index. Its `metadata` is copied to each of its chunks.
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub struct SourceDocument {
    /// The document's id.
    pub document_id: String,
    /// Its Markdown text.
    pub text: String,
    /// Its metadata; empty by default.
    pub metadata: Map<String, Value>,
}

impl SourceDocument {
    /// A document with no metadata.
    pub fn new(document_id: impl Into<String>, text: impl Into<String>) -> Self {
        Self { document_id: document_id.into(), text: text.into(), metadata: Map::new() }
    }
}

/// NFC, with LF line endings.
pub(crate) fn normalize_text(text: &str) -> String {
    // NFC follows the `unicode-normalization` crate's Unicode version (divergence D-21).
    text.nfc().collect::<String>().replace("\r\n", "\n").replace('\r', "\n")
}

/// The text whose SHA-256 is the fingerprint of `document`, whose text is already normalized:
/// its metadata's keys are sorted, so that equal metadata gives equal text.
pub(crate) fn fingerprint_source(
    document: &SourceDocument,
    chunking: ChunkOptions,
    model: &str,
) -> String {
    stringify(&json!([
        "lugos.rag.v1",
        document.text,
        chunking.size,
        chunking.overlap,
        model,
        document.metadata
    ]))
}
