// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/contracts/listable-vector-port-cases.test.ts
//!
//! The listable vector port contract (ADR 0020, section 7): `memory_vector_port` passes every
//! case, and each planted port fails the case named for its fault. `lugos-rag` runs the same
//! contract through an adapter that implements its `ListableVectorPort`.

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{BoxError, VectorDocument, VectorHit, VectorPort, VectorQuery};
use lugos_testing::{
    ContractCase, DocumentListQueryShape, DocumentPageShape, ListableVectorPortShape,
    ListedDocumentShape, MemoryVectorPort, listable_vector_port_contract, memory_vector_port,
};

/// The names of the cases that fail.
fn failing(cases: &[ContractCase]) -> Vec<String> {
    cases
        .iter()
        .filter(|case| block_on(case.run()).is_err())
        .map(|case| case.name.clone())
        .collect()
}

#[derive(Debug, Clone, Copy)]
enum Fault {
    /// The cursor names the last document but one, so each page starts with a listed one.
    Repeats,
    /// Each page after the first loses its first document.
    Drops,
    /// `limit` is ignored.
    Unbounded,
    /// Every document is listed with the fingerprint `v1`.
    WrongFingerprint,
}

/// A memory port whose `list_documents` has a fault.
struct Planted {
    inner: MemoryVectorPort,
    fault: Fault,
}

fn planted(fault: Fault) -> impl Fn() -> Planted + Send + Sync + 'static {
    move || Planted { inner: memory_vector_port(), fault }
}

impl VectorPort for Planted {
    fn replace_document(&self, document: VectorDocument) -> BoxFuture<'_, Result<(), BoxError>> {
        self.inner.replace_document(document)
    }

    fn fingerprint<'a>(
        &'a self,
        document_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        self.inner.fingerprint(document_id)
    }

    fn delete_document<'a>(&'a self, document_id: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        self.inner.delete_document(document_id)
    }

    fn query(&self, query: VectorQuery) -> BoxFuture<'_, Result<Vec<VectorHit>, BoxError>> {
        self.inner.query(query)
    }
}

impl ListableVectorPortShape for Planted {
    fn list_documents(
        &self,
        mut query: DocumentListQueryShape,
    ) -> BoxFuture<'_, Result<DocumentPageShape, BoxError>> {
        async move {
            let first = query.cursor.is_none();
            if let Fault::Unbounded = self.fault {
                query.limit = 1_000;
            }
            let mut page = self.inner.list_documents(query).await?;
            match self.fault {
                Fault::Repeats if page.cursor.is_some() && page.items.len() >= 2 => {
                    page.cursor = Some(page.items[page.items.len() - 2].document_id.clone());
                }
                Fault::Drops if !first && !page.items.is_empty() => {
                    page.items.remove(0);
                }
                Fault::WrongFingerprint => {
                    for item in &mut page.items {
                        *item = ListedDocumentShape {
                            document_id: item.document_id.clone(),
                            fingerprint: "v1".to_owned(),
                        };
                    }
                }
                _ => {}
            }
            Ok(page)
        }
        .boxed()
    }
}

/// FR-FU12: given listableVectorPortContract and planted ports that repeat an id across pages,
/// drop a document, ignore limit or list a wrong fingerprint, when the contract runs against each
/// and against memoryVectorPort, then the memory port passes every case and each planted port
/// fails the case named for its fault
#[test]
fn each_planted_port_fails_the_case_named_for_its_fault() {
    let cases = listable_vector_port_contract(memory_vector_port);
    assert_eq!(cases.len(), 4);
    assert_eq!(failing(&cases), Vec::<String>::new());

    let names: Vec<String> = cases.iter().map(|case| case.name.clone()).collect();
    let faults = [
        ("listDocuments: no document is listed twice across the pages", Fault::Repeats),
        (
            "listDocuments: every document present for the whole paging is listed, and one deleted before its page is not",
            Fault::Drops,
        ),
        (
            "listDocuments: a page holds at most limit documents, and only the last page has no cursor",
            Fault::Unbounded,
        ),
        (
            "listDocuments: each document is listed with the fingerprint it was last stored with",
            Fault::WrongFingerprint,
        ),
    ];
    for (name, fault) in faults {
        assert!(names.iter().any(|case| case == name), "{name}");
        let failed = failing(&listable_vector_port_contract(planted(fault)));
        assert!(failed.iter().any(|case| case == name), "{fault:?}: {failed:?}");
    }
}
