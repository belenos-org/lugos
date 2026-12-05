// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/contracts/lifecycle-cases.test.ts
//!
//! The lifecycle contracts (ADR 0017, sections 3 to 5): the managed memory conversation store and
//! reference managed run and approval stores pass every case, and a planted store fails the cases
//! of the rule it breaks. `lugos-hitl` runs the same contracts against its memory run and
//! approval stores.

mod support;

use lugos_testing::{
    ContractCase, approval_store_lifecycle_contract, conversation_store_lifecycle_contract,
    managed_memory_conversation_store, run_store_lifecycle_contract,
};
use support::failing;
use support::managed::{
    Plant, lenient_approval_store, planted_conversations, reference_approval_store,
    reference_run_store,
};

/// The names of the cases whose name starts with `prefix`, and of those among them that fail.
fn outcomes(cases: Vec<ContractCase>, prefix: &str) -> (Vec<String>, Vec<String>) {
    let named: Vec<ContractCase> =
        cases.into_iter().filter(|case| case.name.starts_with(prefix)).collect();
    (named.iter().map(|case| case.name.clone()).collect(), failing(&named))
}

fn contracts() -> Vec<Vec<ContractCase>> {
    vec![
        conversation_store_lifecycle_contract(managed_memory_conversation_store),
        run_store_lifecycle_contract(reference_run_store),
        approval_store_lifecycle_contract(reference_approval_store),
    ]
}

/// Expects every case of `prefix` to pass for each contract, and the planted store to fail one.
fn capability(prefix: &str, plant: Plant, count: usize) {
    for cases in contracts() {
        let (names, failed) = outcomes(cases, prefix);
        assert!(!names.is_empty(), "{prefix}");
        assert_eq!(failed, Vec::<String>::new());
    }
    let (names, failed) =
        outcomes(conversation_store_lifecycle_contract(planted_conversations(plant)), prefix);
    assert_eq!(names.len(), count);
    assert!(!failed.is_empty(), "{plant:?}");
}

/// FR-GOV2: given a managed memory conversation store and reference managed run and approval
/// stores, when delete is called twice on a unit and once on a leased run, then the delete cases
/// pass: ok then missing, nothing of the unit read or listed, the others unchanged, the leased
/// run's holder lost and acquire missing, an append after delete starting anew; a store whose
/// delete keeps the unit fails them
#[test]
fn delete_cases() {
    capability("delete:", Plant::DeleteKeeps, 2);
}

/// FR-GOV3: given the managed stores with a clock the cases move, when prune runs with before,
/// status and limit, then the prune cases pass: the units last written before the cut and their
/// ids, ended runs by default and never running ones, approval units with a stored run and no
/// answerable request, limit bounding each call, nothing the second time; a store whose prune
/// ignores before fails them
#[test]
fn prune_cases() {
    capability("prune:", Plant::PruneIgnoresBefore, 2);
}

/// FR-GOV4: given 25 units at distinct and equal times, 10 labelled subject u1, when list is
/// paged, filtered, written during a traversal and given invalid queries, then the list cases
/// pass: pages of 7, 7, 7 and 4 by (updatedAt, id), each summary exactly id, updatedAt, labels
/// and a run status, exact filters, each unit once, and rejections that change nothing; a store
/// whose list ignores the cursor fails them
#[test]
fn list_cases() {
    capability("list", Plant::ListIgnoresCursor, 4);
}

/// FR-GOV5: given one managed store of each kind and the scopes A, B, none and the empty tenant,
/// when the same ids are written under each and every method is called under A, then the
/// isolation cases pass: each tenant reads, lists, prunes and deletes only its own units, a claim
/// under B of A's run gives missing, and the empty tenant rejects; a store that ignores the scope
/// fails them
#[test]
fn isolation_cases() {
    capability("isolation:", Plant::IgnoresScope, 3);
    // A store whose later write method accepts the empty tenant fails, though its first refuses.
    let empty = "isolation: the empty tenant rejects";
    let (names, failed) =
        outcomes(approval_store_lifecycle_contract(lenient_approval_store), empty);
    assert_eq!((names, failed), (vec![empty.to_owned()], vec![empty.to_owned()]));
}
