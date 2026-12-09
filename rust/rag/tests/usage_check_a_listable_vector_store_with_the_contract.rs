// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/rag/test/usage/check-a-listable-vector-store-with-the-contract.test.ts
//!
//! Task: give a vector store adapter `list_documents`, so that an application can find every
//! document to erase or re-index, and check it with `listable_vector_port_contract` (ADR 0020,
//! section 7). The adapter here wraps `memory_vector_port` as a store adapter wraps its client.
//! Rust traits are nominal: the adapter implements `lugos-rag`'s `ListableVectorPort` and
//! `lugos-testing`'s `ListableVectorPortShape`, whose types have the same JSON forms.

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{BoxError, VectorDocument, VectorHit, VectorPort, VectorQuery};
use lugos_rag::{DocumentListQuery, DocumentPage, ListableVectorPort, ListedDocument};
use lugos_testing::{
    DocumentListQueryShape, DocumentPageShape, ListableVectorPortShape, MemoryVectorPort,
    listable_vector_port_contract, memory_vector_port,
};
use serde::Serialize;
use serde::de::DeserializeOwned;

/// A vector store adapter that implements `ListableVectorPort`.
struct ListableStore {
    store: MemoryVectorPort,
}

fn listable_store() -> ListableStore {
    ListableStore { store: memory_vector_port() }
}

/// Converts a value to the type of the other declaration through its JSON form.
fn through_json<T: Serialize, U: DeserializeOwned>(value: &T) -> Result<U, BoxError> {
    Ok(serde_json::from_value(serde_json::to_value(value)?)?)
}

impl VectorPort for ListableStore {
    fn replace_document(&self, document: VectorDocument) -> BoxFuture<'_, Result<(), BoxError>> {
        self.store.replace_document(document)
    }

    fn fingerprint<'a>(
        &'a self,
        document_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        self.store.fingerprint(document_id)
    }

    fn delete_document<'a>(&'a self, document_id: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        self.store.delete_document(document_id)
    }

    fn query(&self, query: VectorQuery) -> BoxFuture<'_, Result<Vec<VectorHit>, BoxError>> {
        self.store.query(query)
    }
}

impl ListableVectorPort for ListableStore {
    fn list_documents(
        &self,
        query: DocumentListQuery,
    ) -> BoxFuture<'_, Result<DocumentPage, BoxError>> {
        async move {
            let mut shape = DocumentListQueryShape::new(query.limit);
            shape.cursor = query.cursor;
            let page = ListableVectorPortShape::list_documents(&self.store, shape).await?;
            let items = page
                .items
                .into_iter()
                .map(|item| ListedDocument {
                    document_id: item.document_id,
                    fingerprint: item.fingerprint,
                })
                .collect();
            Ok(DocumentPage { items, cursor: page.cursor })
        }
        .boxed()
    }
}

/// The contract of `lugos-testing` calls the adapter's `ListableVectorPort`.
impl ListableVectorPortShape for ListableStore {
    fn list_documents(
        &self,
        query: DocumentListQueryShape,
    ) -> BoxFuture<'_, Result<DocumentPageShape, BoxError>> {
        async move {
            let page = ListableVectorPort::list_documents(self, through_json(&query)?).await?;
            through_json(&page)
        }
        .boxed()
    }
}

/// FR-FU12: given an adapter that implements ListableVectorPort, when listableVectorPortContract
/// runs against it, then it passes every case, and an application pages through it to erase every
/// document
#[test]
fn an_adapter_passes_the_contract_and_pages_to_erase_every_document() {
    let cases = listable_vector_port_contract(listable_store);
    assert_eq!(cases.len(), 6);
    for case in &cases {
        assert_eq!(block_on(case.run()), Ok(()), "{}", case.name);
    }

    block_on(async {
        let vectors = listable_store();
        for document_id in ["guide", "faq", "terms"] {
            let document = VectorDocument {
                document_id: document_id.to_owned(),
                fingerprint: format!("{document_id}-v1"),
                chunks: Vec::new(),
            };
            vectors.replace_document(document).await.unwrap();
        }
        // Erase page by page: a document deleted after its page is listed does not fail the
        // paging.
        let mut cursor = None;
        loop {
            let mut query = DocumentListQuery::new(2);
            query.cursor = cursor;
            let page = ListableVectorPort::list_documents(&vectors, query).await.unwrap();
            for item in &page.items {
                vectors.delete_document(&item.document_id).await.unwrap();
            }
            cursor = page.cursor;
            if cursor.is_none() {
                break;
            }
        }
        let rest = ListableVectorPort::list_documents(&vectors, DocumentListQuery::new(10));
        assert_eq!(rest.await.unwrap(), DocumentPage::default());
    });
}
