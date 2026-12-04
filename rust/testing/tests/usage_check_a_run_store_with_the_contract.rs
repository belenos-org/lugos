// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/check-a-run-store-with-the-contract.test.ts
//!
//! Task: check the durable run store your application writes with `run_store_contract` before a
//! durable run saves through it. `make_store()` returns a fresh, empty store. Every loaded record
//! must equal itself after a JSON round trip; journal order is free. Here an application's own
//! store (`MapRunStore` in the tests' support) passes, and stores that break one rule each fail
//! the case that names it. FR-RS1 (unit_run_store_contract.rs) runs eleven such broken stores.

mod support;

use lugos_testing::{ContractCase, run_store_contract};
use support::{MapRunStore, Plant, failing, run_case};

fn cases() -> Vec<ContractCase> {
    run_store_contract(|| MapRunStore::new(Plant::None))
}

/// it(name, run)
#[test]
fn every_case_registered_as_a_test_passes() {
    // Each case is registered as a test of its own below; here, every case the contract lists.
    let cases = cases();
    assert_eq!(cases.len(), 8);
    assert_eq!(failing(&cases), Vec::<String>::new());
}

/// create: stores a new record, which load returns whole, unchanged by a JSON round trip; an
/// existing runId gives conflict and is not overwritten
#[test]
fn create() {
    let name = "create: stores a new record, which load returns whole, unchanged by a JSON round trip; an existing runId gives conflict and is not overwritten";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// acquire: with the current version and a free or expired lease, increments the version, sets
/// the lease and the status running; an unknown run gives missing
#[test]
fn acquire() {
    let name = "acquire: with the current version and a free or expired lease, increments the version, sets the lease and the status running; an unknown run gives missing";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// acquire: compare-and-set: a live lease or a stale version gives conflict with the stored
/// record and changes nothing
#[test]
fn acquire_compare_and_set() {
    let name = "acquire: compare-and-set: a live lease or a stale version gives conflict with the stored record and changes nothing";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// write: under the lease, applies the update and renews or releases the lease without changing
/// the version
#[test]
fn write_under_the_lease() {
    let name = "write: under the lease, applies the update and renews or releases the lease without changing the version";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// write: fencing: after a takeover, a write with the old owner or version gives lost and changes
/// nothing
#[test]
fn write_fencing() {
    let name = "write: fencing: after a takeover, a write with the old owner or version gives lost and changes nothing";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// ended: an ended record never changes: write gives lost, even under its lease, and acquire gives
/// conflict
#[test]
fn ended() {
    let name = "ended: an ended record never changes: write gives lost, even under its lease, and acquire gives conflict";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// write: a journal entry replaces the one with the same key, or is added, whole with its attempt
/// and outcome
#[test]
fn write_journal_entry() {
    let name = "write: a journal entry replaces the one with the same key, or is added, whole with its attempt and outcome";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// write: concurrent writes of distinct journal entries under one lease both persist
#[test]
fn write_concurrent_entries() {
    let name = "write: concurrent writes of distinct journal entries under one lease both persist";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// given a store that treats a lease as live until strictly after expiresAt, when the contract
/// runs, then the acquire case fails: a lease whose expiresAt equals now is expired
#[test]
fn a_lease_expiring_now_is_expired() {
    let failed = failing(&run_store_contract(|| MapRunStore::new(Plant::StrictExpiry)));
    assert!(
        failed.iter().any(|name| name
            .starts_with("acquire: with the current version and a free or expired lease")),
        "{failed:?}"
    );
}

/// given a store that lets a write through whatever its lease, when another owner took the run
/// over, then the stale write is applied and the fencing case fails
#[test]
fn an_unfenced_write_fails_the_fencing_case() {
    // The bug: it writes under the stored lease instead of checking the caller's.
    let failed = failing(&run_store_contract(|| MapRunStore::new(Plant::WriteIgnoresFencing)));
    assert!(
        failed.iter().any(|name| name.starts_with("write: fencing: after a takeover")),
        "{failed:?}"
    );
}
