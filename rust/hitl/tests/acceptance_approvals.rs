// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/acceptance/approvals.test.ts
//!
//! The reference memory store against the shared approval store contract (ADR 0004, section 4):
//! FR-H7 and FR-DU3. FR-H1 to FR-H6 are carried by the usage tests.

mod support;

use lugos_hitl::memory_approval_store;
use lugos_testing::approval_store_contract;
use support::planted::{Plant, Planted, failed};

/// FR-H7: given approvalStoreContract, when it runs against memoryApprovalStore and a planted
/// store that ignores version, then the first passes, including the conflict on put of an
/// existing id and a second claimRun on the same version, and the planted store fails the
/// compare-and-set cases
#[test]
fn the_memory_store_passes_and_a_version_blind_store_fails_compare_and_set() {
    let cases = approval_store_contract(memory_approval_store);
    let names: Vec<String> = cases.iter().map(|case| case.name.clone()).collect();
    assert!(
        names.iter().any(|name| name.starts_with("put: ") && name.contains("existing requestId"))
    );
    assert!(
        names
            .iter()
            .any(|name| name.starts_with("claimRun: a second claimRun on the same version"))
    );
    assert_eq!(failed(&cases), Vec::<String>::new());

    let planted = failed(&approval_store_contract(|| Planted::new(Plant::VersionBlind)));
    let compare_and_set: Vec<String> =
        names.iter().filter(|name| name.contains("compare-and-set")).cloned().collect();
    assert_eq!(compare_and_set.len(), 2);
    assert_eq!(planted, compare_and_set);
}

/// FR-DU3: given approvalStoreContract, when it runs against a planted store that drops
/// outcomeUnknown, then the planted store fails the new case; memoryApprovalStore passes it
#[test]
fn a_store_dropping_outcome_unknown_fails_the_new_case() {
    let cases = approval_store_contract(memory_approval_store);
    let kept: Vec<String> = cases
        .iter()
        .map(|case| case.name.clone())
        .filter(|name| name.starts_with("put: keeps outcomeUnknown"))
        .collect();
    assert_eq!(kept.len(), 1);
    assert_eq!(failed(&cases), Vec::<String>::new());

    let planted = failed(&approval_store_contract(|| Planted::new(Plant::DropsOutcomeUnknown)));
    assert_eq!(planted, kept);
}
