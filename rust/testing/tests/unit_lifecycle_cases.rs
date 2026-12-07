// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/contracts/lifecycle-cases.test.ts
//!
//! The lifecycle contracts (ADR 0017, sections 3 to 5): the managed memory conversation store and
//! reference managed run and approval stores pass every case, and a planted store fails the cases
//! of the rule it breaks. `lugos-hitl` runs the same contracts against its memory run and
//! approval stores. The opaque-field contract runs against reference stores whose slots hold any
//! JSON (divergence D-16, closed in M18).

mod support;

use futures::future::BoxFuture;
use lugos_core::{BoxError, Created, Lease, RecordLease, Written};
use lugos_testing::{
    AcquiredOf, ContractCase, Deleted, LifecycleShape, ListQueryShape, ManagedRunStoreShape,
    OpaqueStores, Page, PruneQueryShape, RunRecordOf, RunWriteOf, ScopeShape,
    approval_store_lifecycle_contract, conversation_store_lifecycle_contract,
    managed_memory_conversation_store, opaque_field_contract, run_store_lifecycle_contract,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::failing;
use support::managed::{
    Plant, ReferenceRunStore, lenient_approval_store, opaque_approval_store, opaque_run_store,
    planted_conversations, reference_approval_store, reference_run_store,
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

/// A run store that keeps only the object fields of a state, as typed columns would.
struct Columns(ReferenceRunStore<Value>);

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

impl LifecycleShape for Columns {
    fn delete<'a>(&'a self, id: &'a str, scope: &'a ScopeShape) -> Out<'a, Deleted> {
        self.0.delete(id, scope)
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<String>> {
        self.0.prune(query, scope)
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape, scope: &'a ScopeShape) -> Out<'a, Page> {
        self.0.list(query, scope)
    }
}

impl ManagedRunStoreShape<Value> for Columns {
    fn create<'a>(
        &'a self,
        mut record: RunRecordOf<Value>,
        scope: &'a ScopeShape,
    ) -> Out<'a, Created> {
        record.state = match record.state {
            Value::Object(mut fields) => {
                fields.insert("v".to_owned(), json!(1));
                Value::Object(fields)
            }
            _ => json!({}),
        };
        self.0.create(record, scope)
    }

    fn load<'a>(
        &'a self,
        run_id: &'a str,
        scope: &'a ScopeShape,
    ) -> Out<'a, Option<RunRecordOf<Value>>> {
        self.0.load(run_id, scope)
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
        scope: &'a ScopeShape,
    ) -> Out<'a, AcquiredOf<Value>> {
        self.0.acquire(run_id, version, lease, now, scope)
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWriteOf<Value>,
        scope: &'a ScopeShape,
    ) -> Out<'a, Written> {
        self.0.write(run_id, lease, update, scope)
    }
}

/// FR-GOV6: given opaqueFieldContract, reference run and approval stores with JsonValue slots, and
/// a run store that rebuilds its state from typed fields, when the contract runs against each,
/// then an envelope object, a string and a JSON array read back deep-equal through create, write,
/// load, saveRun, loadRun, claimRun, put, get and answer, and the rebuilding store fails
#[test]
fn opaque_field_cases() {
    let zero = || -> Arc<dyn lugos_core::Clock> { Arc::new(lugos_testing::fixed_clock(0, 0)) };
    let passing = opaque_field_contract(
        OpaqueStores::default()
            .runs(move || opaque_run_store(zero()))
            .approvals(move || opaque_approval_store(zero())),
    );
    let (names, failed) = outcomes(passing, "opaque fields:");
    assert_eq!(names.len(), 2);
    assert_eq!(failed, Vec::<String>::new());

    let columns = OpaqueStores::default().runs(move || Columns(opaque_run_store(zero())));
    let (_, failed) = outcomes(opaque_field_contract(columns), "opaque fields:");
    assert_eq!(failed.len(), 1);
}
