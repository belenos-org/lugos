// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/list-the-documents-of-a-memory-vector-port.test.ts
//!
//! Task: page through every document a `memory_vector_port` holds, to erase or re-index them (ADR
//! 0020, section 7). `list_documents` answers at most `limit` documents with their fingerprints,
//! in ascending order of document id by Unicode code point, and a cursor while documents remain.

use futures::executor::block_on;
use lugos_core::{ErrorCode, LugosError, VectorDocument, VectorPort, VectorRecord};
use lugos_testing::{
    DocumentListQueryShape, DocumentPageShape, ListableVectorPortShape, ListedDocumentShape,
    MemoryVectorPort, memory_vector_port,
};
use serde_json::Map;

/// A memory port holding one chunk for each id, stored with the fingerprint `<id>-v1`.
async fn holding(document_ids: &[&str]) -> MemoryVectorPort {
    let port = memory_vector_port();
    for document_id in document_ids {
        let chunk = VectorRecord {
            id: format!("{document_id}#0"),
            document_id: (*document_id).to_owned(),
            content: (*document_id).to_owned(),
            metadata: Map::new(),
            vector: vec![1.0],
        };
        let document = VectorDocument {
            document_id: (*document_id).to_owned(),
            fingerprint: format!("{document_id}-v1"),
            chunks: vec![chunk],
        };
        port.replace_document(document).await.unwrap();
    }
    port
}

fn listed(document_ids: &[&str]) -> Vec<ListedDocumentShape> {
    document_ids
        .iter()
        .map(|id| ListedDocumentShape {
            document_id: (*id).to_owned(),
            fingerprint: format!("{id}-v1"),
        })
        .collect()
}

async fn page(
    port: &impl ListableVectorPortShape,
    limit: usize,
    cursor: Option<String>,
) -> DocumentPageShape {
    let mut query = DocumentListQueryShape::new(limit);
    query.cursor = cursor;
    port.list_documents(query).await.unwrap()
}

/// FR-FU11: given memoryVectorPort holding five documents, when listDocuments pages with limit 2
/// to the end, then each document id appears exactly once with its fingerprint, in ascending
/// code-point order, and the last page has no cursor
#[test]
fn pages_in_code_point_order() {
    block_on(async {
        // U+FF5A comes before U+1F600 by code point, although its UTF-16 unit is the greater one.
        let port = holding(&["b", "\u{FF5A}", "\u{1F600}", "a", "B"]).await;

        let first = page(&port, 2, None).await;
        assert_eq!(first.items, listed(&["B", "a"]));
        assert!(first.cursor.is_some());
        let second = page(&port, 2, first.cursor).await;
        assert_eq!(second.items, listed(&["b", "\u{FF5A}"]));
        assert!(second.cursor.is_some());
        let last = page(&port, 2, second.cursor).await;
        assert_eq!(last, DocumentPageShape { items: listed(&["\u{1F600}"]), cursor: None });
    });
}

/// FR-FU11: given memoryVectorPort holding five documents, when a document is deleted between
/// two pages, then it is not listed and the paging does not fail
#[test]
fn a_deleted_document_is_not_listed() {
    block_on(async {
        let port = holding(&["a", "b", "c", "d", "e"]).await;
        let first = page(&port, 2, None).await;
        assert_eq!(first.items, listed(&["a", "b"]));
        // The last document listed, which the cursor names, and one not listed yet.
        port.delete_document("b").await.unwrap();
        port.delete_document("d").await.unwrap();
        let next = page(&port, 2, first.cursor).await;
        assert_eq!(next, DocumentPageShape { items: listed(&["c", "e"]), cursor: None });
    });
}

/// FR-FU11: given memoryVectorPort holding five documents, when limit is 0, 1,001 or not an
/// integer, then each is refused with config_invalid before any read
///
/// A limit that is not an integer cannot be written: `limit` is a `usize` (divergence D-10).
#[test]
fn an_invalid_limit_is_refused() {
    block_on(async {
        let port = holding(&["a", "b", "c", "d", "e"]).await;
        for limit in [0, 1_001] {
            let error = port.list_documents(DocumentListQueryShape::new(limit)).await.unwrap_err();
            let code = error.downcast_ref::<LugosError>().map(|error| error.code);
            assert_eq!(code, Some(ErrorCode::ConfigInvalid), "limit {limit}");
        }
        assert_eq!(page(&port, 1_000, None).await.items.len(), 5);
    });
}
