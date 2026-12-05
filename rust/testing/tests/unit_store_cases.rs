// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/contracts/store-cases.test.ts
//!
//! The cases of `approval_store_contract`: a planted store fails the case that names its
//! violation. These guard the contract suite itself (M10 G-2); how an adapter author uses it is
//! in `usage_check_an_approval_store_with_the_contract.rs`. The vector port, conversation store
//! and run store cases of the reference file belong to later tasks.

mod support;

use lugos_testing::approval_store_contract;
use support::approvals::{Break, MapApprovalStore};
use support::failing;

/// fails "%s" for a store that breaks it
#[test]
fn each_approval_store_plant_fails_its_case() {
    let plants = [
        (
            "put: stores a new record, and returns conflict with the stored record for an existing requestId, without overwriting it",
            Break::PutHidesConflict,
        ),
        (
            "answer: with the current version, applies the update and increments the version",
            Break::AnswerKeepsVersion,
        ),
        ("answer: an unknown requestId returns missing", Break::AnswerMissingAsConflict),
        (
            "saveRun: loadRun returns the latest state, unclaimed, with a new version on each save",
            Break::SavesOnce,
        ),
        (
            "claimRun: a second claimRun on the same version returns conflict, and an unknown run returns missing",
            Break::ClaimsWithoutStoring,
        ),
        (
            "pendingFor: lists pending records by createdAt, for one assignee or all, expired or not",
            Break::PendingReversed,
        ),
        ("forRun: lists every record of the run, and only those", Break::ForRunEmpty),
    ];
    for (name, plant) in plants {
        let failed = failing(&approval_store_contract(move || MapApprovalStore::new(plant)));
        assert!(failed.iter().any(|failed| failed == name), "{plant:?}: {failed:?}");
    }
}
