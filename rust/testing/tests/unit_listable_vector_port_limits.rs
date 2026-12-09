// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/contracts/listable-vector-port-cases.test.ts
//!
//! The listable vector port contract on short pages, other limits and invalid limits: the three
//! tests that listable-vector-port-cases.test.ts gained in `lugos-jn3` (ADR 0020 §7);
//! `unit_listable_vector_port_cases.rs` ports the others. A limit of 1.5 cannot be written in Rust (`DocumentListQueryShape::limit` is a `usize`; divergence D-10).

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{BoxError, VectorDocument, VectorHit, VectorPort, VectorQuery};
use lugos_testing::{
    ContractCase, DocumentListQueryShape, DocumentPageShape, ListableVectorPortShape,
    MemoryVectorPort, listable_vector_port_contract, memory_vector_port,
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
enum Paging {
    /// Pages of one document, then an empty last page without a cursor.
    Short,
    /// Pages by two documents whatever the limit.
    ByTwo,
    /// Accepts this invalid limit, and lists two documents for it.
    Accepts(usize),
}

/// A memory port whose `list_documents` pages as `paging` says.
struct Planted {
    inner: MemoryVectorPort,
    paging: Paging,
}

fn planted(paging: Paging) -> impl Fn() -> Planted + Send + Sync + 'static {
    move || Planted { inner: memory_vector_port(), paging }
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
            match self.paging {
                Paging::Accepts(bad) if query.limit == bad => query.limit = 2,
                Paging::Accepts(_) => {}
                Paging::Short | Paging::ByTwo => {
                    self.inner.list_documents(query.clone()).await?;
                    query.limit = if let Paging::Short = self.paging { 1 } else { 2 };
                }
            }
            let mut page = self.inner.list_documents(query).await?;
            if let Paging::Short = self.paging {
                page.cursor = page.items.last().map(|last| last.document_id.clone());
            }
            Ok(page)
        }
        .boxed()
    }
}

/// given a port that answers pages of one document and then an empty last page without a cursor,
/// when listableVectorPortContract runs against it, then it passes every case
#[test]
fn short_pages_pass_every_case() {
    let failed = failing(&listable_vector_port_contract(planted(Paging::Short)));
    assert_eq!(failed, Vec::<String>::new());
}

/// given a port that pages by two documents whatever the limit, when listableVectorPortContract
/// runs against it, then it fails the case that pages with limits 1 and 3
#[test]
fn pages_by_two_fail_the_case_of_other_limits() {
    let name = "listDocuments: with limits 1 and 3 too, a page holds at most limit documents, only the last page has no cursor, and every document is listed once";
    let cases = listable_vector_port_contract(memory_vector_port);
    assert!(cases.iter().any(|case| case.name == name));
    assert_eq!(failing(&listable_vector_port_contract(planted(Paging::ByTwo))), [name]);
}

/// given ports that accept a limit of 0, 1,001 or 1.5, when listableVectorPortContract runs
/// against each, then each fails the case that refuses invalid limits
#[test]
fn ports_accepting_an_invalid_limit_fail_the_case_of_invalid_limits() {
    let name = "listDocuments: a limit of 0, 1,001 or 1.5 rejects with a LugosError coded config_invalid before any read";
    let cases = listable_vector_port_contract(memory_vector_port);
    assert!(cases.iter().any(|case| case.name == name));
    for bad in [0, 1_001] {
        let failed = failing(&listable_vector_port_contract(planted(Paging::Accepts(bad))));
        assert_eq!(failed, [name], "{bad}");
    }
}
