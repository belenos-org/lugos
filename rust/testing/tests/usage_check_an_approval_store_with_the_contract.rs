// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/check-an-approval-store-with-the-contract.test.ts
//!
//! Task: check the approval store your application writes with `approval_store_contract`.
//! `make_store()` returns a fresh, empty store. The reference in-memory store ships with
//! `lugos-hitl` and runs this contract there (FR-H7); here an application's own store
//! (`MapApprovalStore` in the tests' support) passes it, and stores that break one rule each fail
//! the case that names it: compare-and-set (FR-H7), the request's `effect` and `request_reason`
//! (FR-H8), `elicitation`, `content` and `action` (FR-ASK4), `outcome_unknown` (FR-DU3).

mod support;

use lugos_testing::{ContractCase, approval_store_contract};
use support::approvals::{Break, Field, MapApprovalStore};
use support::{failing, run_case};

fn contract(plant: Break) -> Vec<ContractCase> {
    approval_store_contract(move || MapApprovalStore::new(plant))
}

fn names(cases: &[ContractCase]) -> Vec<String> {
    cases.iter().map(|case| case.name.clone()).collect()
}

fn passes(name: &str) {
    assert_eq!(run_case(&contract(Break::None), name), Ok(()));
}

/// it(name, run)
#[test]
fn every_case_registered_as_a_test_passes() {
    // Each case is registered as a test of its own below; here, every case the contract lists.
    let cases = contract(Break::None);
    assert_eq!(cases.len(), 12);
    assert_eq!(failing(&cases), Vec::<String>::new());
}

/// put: stores a new record, and returns conflict with the stored record for an existing
/// requestId, without overwriting it
#[test]
fn put_conflict() {
    passes(
        "put: stores a new record, and returns conflict with the stored record for an existing requestId, without overwriting it",
    );
}

/// put: keeps the effect and the requestReason, through answer and every read, apart from the
/// answer reason
#[test]
fn put_keeps_effect_and_request_reason() {
    passes(
        "put: keeps the effect and the requestReason, through answer and every read, apart from the answer reason",
    );
}

/// answer: keeps the elicitation, and the content and action of the answer, through put, answer
/// and every read
#[test]
fn answer_keeps_the_elicitation() {
    passes(
        "answer: keeps the elicitation, and the content and action of the answer, through put, answer and every read",
    );
}

/// put: keeps outcomeUnknown, through answer and every read
#[test]
fn put_keeps_outcome_unknown() {
    passes("put: keeps outcomeUnknown, through answer and every read");
}

/// answer: with the current version, applies the update and increments the version
#[test]
fn answer_current_version() {
    passes("answer: with the current version, applies the update and increments the version");
}

/// answer: compare-and-set: a stale version returns conflict with the stored record and changes
/// nothing
#[test]
fn answer_compare_and_set() {
    passes(
        "answer: compare-and-set: a stale version returns conflict with the stored record and changes nothing",
    );
}

/// answer: an unknown requestId returns missing
#[test]
fn answer_unknown() {
    passes("answer: an unknown requestId returns missing");
}

/// saveRun: loadRun returns the latest state, unclaimed, with a new version on each save
#[test]
fn save_run() {
    passes("saveRun: loadRun returns the latest state, unclaimed, with a new version on each save");
}

/// claimRun: a second claimRun on the same version returns conflict, and an unknown run returns
/// missing
#[test]
fn claim_run_twice() {
    passes(
        "claimRun: a second claimRun on the same version returns conflict, and an unknown run returns missing",
    );
}

/// claimRun: compare-and-set: a stale version returns conflict, and the current version claims
/// the run
#[test]
fn claim_run_compare_and_set() {
    passes(
        "claimRun: compare-and-set: a stale version returns conflict, and the current version claims the run",
    );
}

/// pendingFor: lists pending records by createdAt, for one assignee or all, expired or not
#[test]
fn pending_for() {
    passes(
        "pendingFor: lists pending records by createdAt, for one assignee or all, expired or not",
    );
}

/// forRun: lists every record of the run, and only those
#[test]
fn for_run() {
    passes("forRun: lists every record of the run, and only those");
}

/// given approvalStoreContract, when it runs against the store and a broken store that ignores
/// version, then the store passes every case, including the conflict on put of an existing id and
/// a second claimRun on the same version, and the broken store fails exactly the compare-and-set
/// cases
#[test]
fn a_version_blind_store_fails_the_compare_and_set_cases() {
    let names = names(&contract(Break::None));
    assert!(
        names.iter().any(|name| name.starts_with("put: ") && name.contains("existing requestId"))
    );
    assert!(
        names
            .iter()
            .any(|name| name.starts_with("claimRun: a second claimRun on the same version"))
    );
    assert_eq!(failing(&contract(Break::None)), Vec::<String>::new());

    let compare_and_set: Vec<String> =
        names.iter().filter(|name| name.contains("compare-and-set")).cloned().collect();
    assert_eq!(compare_and_set.len(), 2);
    assert_eq!(failing(&contract(Break::VersionBlind)), compare_and_set);
}

/// given a store that lets a claimed run be claimed again on the same version, when the contract
/// runs, then the second-claim case fails, so two resumes cannot both continue one run
#[test]
fn a_reclaiming_store_fails_the_second_claim_case() {
    let failed = failing(&contract(Break::Reclaims));
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(
        failed[0].starts_with("claimRun: a second claimRun on the same version returns conflict"),
        "{failed:?}"
    );
}

/// given stores that drop effect or requestReason, when the contract runs, then each fails the
/// case that keeps both fields
#[test]
fn stores_dropping_effect_or_request_reason_fail() {
    let kept = |name: &String| name.starts_with("put: keeps the effect and the requestReason");
    let failed = failing(&contract(Break::Drops(Field::RequestReason)));
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(kept(&failed[0]), "{failed:?}");
    let without_effect = failing(&contract(Break::Drops(Field::Effect)));
    assert_eq!(without_effect.iter().filter(|name| kept(name)).count(), 1, "{without_effect:?}");
}

/// given stores that drop elicitation, content or action, when the contract runs, then each fails
/// the case that keeps the three fields
#[test]
fn stores_dropping_an_elicitation_field_fail() {
    let kept = |name: &&String| {
        name.starts_with("answer: keeps the elicitation, and the content and action of the answer")
    };
    for field in [Field::Elicitation, Field::Content, Field::Action] {
        // Stores records without the field, and loses it again from each answered record.
        let failed = failing(&contract(Break::Drops(field)));
        assert_eq!(failed.iter().filter(kept).count(), 1, "{field:?}: {failed:?}");
    }
}

/// given a store that drops outcomeUnknown, when the contract runs, then it fails only the case
/// that keeps it
#[test]
fn a_store_dropping_outcome_unknown_fails_only_its_case() {
    let failed = failing(&contract(Break::Drops(Field::OutcomeUnknown)));
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(failed[0].starts_with("put: keeps outcomeUnknown"), "{failed:?}");
}
