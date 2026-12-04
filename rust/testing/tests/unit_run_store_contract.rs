// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/contracts/run-store-contract.test.ts
//!
//! FR-RS1: `run_store_contract` passes against a reference store written in the test and fails at
//! least one case against each planted store.

mod support;

use lugos_testing::run_store_contract;
use support::{MapRunStore, PLANTS, Plant, failing};

/// FR-RS1: given runStoreContract, when it runs against a reference store written in the test,
/// and against planted stores: one whose `create` overwrites; one whose `acquire` ignores a live
/// lease, ignores a stale version, acquires an `ended` run or does not increment the version; one
/// whose `write` ignores fencing after a takeover or changes an `ended` record; one that appends
/// a journal entry instead of replacing it by key; one that drops an entry's outcome or
/// `attempt`; one that reads, modifies and writes the whole record, so that one of two concurrent
/// writes is lost, then the reference store passes every case, including two `write`s of
/// distinct entries run with `Promise.all` and records equal after a JSON round trip; each
/// planted store fails at least one case
#[test]
fn the_reference_store_passes_and_each_planted_store_fails() {
    let reference = run_store_contract(|| MapRunStore::new(Plant::None));
    let names: Vec<&str> = reference.iter().map(|case| case.name.as_str()).collect();
    assert!(
        names
            .iter()
            .any(|name| name.contains("concurrent writes") && name.contains("both persist"))
    );
    assert!(names.iter().any(|name| name.contains("JSON round trip")));
    assert_eq!(failing(&reference), Vec::<String>::new());

    assert_eq!(PLANTS.len(), 11);
    for plant in PLANTS {
        let failed = failing(&run_store_contract(move || MapRunStore::new(plant)));
        assert!(!failed.is_empty(), "{plant:?}");
    }
}
