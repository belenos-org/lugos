// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/check-a-vector-port-with-the-contract.test.ts
//!
//! Task: check a vector store adapter with `vector_port_contract` before an agent retrieves
//! through it. `make_port()` returns a fresh, empty port of 3-dimensional vectors.
//! `memory_vector_port` passes; each broken port below fails the case that names its bug. The
//! contract has one row more than the reference's strictness case: a filter value `1.0` matches a
//! stored `1`, which a Rust adapter comparing `serde_json` values with `==` gets wrong.

mod support;

use lugos_testing::{ContractCase, memory_vector_port, vector_port_contract};
use support::vectors::{Plant, planted};
use support::{failing, run_case};

fn passes(name: &str) {
    assert_eq!(run_case(&vector_port_contract(memory_vector_port), name), Ok(()));
}

fn failing_with(plant: Plant) -> Vec<String> {
    failing(&vector_port_contract(move || planted(plant)))
}

/// it(name, run)
#[test]
fn every_case_registered_as_a_test_passes() {
    // Each case is registered as a test of its own below; here, every case the contract lists.
    let cases: Vec<ContractCase> = vector_port_contract(memory_vector_port);
    assert_eq!(cases.len(), 7);
    assert_eq!(failing(&cases), Vec::<String>::new());
}

/// filter: a query returns only hits whose metadata satisfies every clause
#[test]
fn filter_every_clause() {
    passes("filter: a query returns only hits whose metadata satisfies every clause");
}

/// filter: conflicting clauses on one key return nothing
#[test]
fn filter_conflicting_clauses() {
    passes("filter: conflicting clauses on one key return nothing");
}

/// filter: a missing key never matches, not even null, and values compare strictly
#[test]
fn filter_missing_keys_and_strict_values() {
    passes("filter: a missing key never matches, not even null, and values compare strictly");
}

/// replaceDocument: the old chunks disappear and the new ones appear together
#[test]
fn replace_document_atomically() {
    passes("replaceDocument: the old chunks disappear and the new ones appear together");
}

/// fingerprint: is the last one stored, and undefined for an unknown or deleted document
#[test]
fn fingerprint_last_stored() {
    passes("fingerprint: is the last one stored, and undefined for an unknown or deleted document");
}

/// deleteDocument: removes every chunk of the document, and only those
#[test]
fn delete_document_only_its_chunks() {
    passes("deleteDocument: removes every chunk of the document, and only those");
}

/// query: returns at most topK hits, filtered first, by similarity descending, equal similarities
/// by id
#[test]
fn query_order_and_top_k() {
    passes(
        "query: returns at most topK hits, filtered first, by similarity descending, equal similarities by id",
    );
}

/// FR-R6: given vectorPortContract, when it runs against memoryVectorPort and a planted port that
/// merges filters, then the first passes and the planted port fails the filter case
#[test]
fn a_port_merging_filters_fails_the_filter_case() {
    let cases = vector_port_contract(memory_vector_port);
    assert!(cases.len() >= 6);
    assert_eq!(failing(&cases), Vec::<String>::new());

    let failed = failing_with(Plant::MergesClauses);
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(failed[0].starts_with("filter: ") && failed[0].contains("conflicting"), "{failed:?}");
}

/// given a port that upserts the new chunks before it prunes the old ones, when a query runs
/// during replaceDocument, then it sees a mix of both versions and the replaceDocument case fails
#[test]
fn a_port_upserting_before_pruning_fails_the_replace_case() {
    assert_eq!(
        failing_with(Plant::UpsertsThenPrunes),
        ["replaceDocument: the old chunks disappear and the new ones appear together"]
    );
}

/// given a port that ignores topK, when the contract runs, then the query case fails
#[test]
fn a_port_ignoring_top_k_fails_the_query_case() {
    let failed = failing_with(Plant::Unbounded);
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(failed[0].starts_with("query: returns at most topK hits"), "{failed:?}");
}
