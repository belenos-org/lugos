// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/check-a-managed-store-with-the-lifecycle-contracts.test.ts
//!
//! Task: check that the managed conversation store your application writes deletes, prunes,
//! lists and separates tenants as lugos expects, with `conversation_store_lifecycle_contract`. The
//! factory receives the clock each case moves: stamp each conversation's last write with it.
//! `run_store_lifecycle_contract` and `approval_store_lifecycle_contract` work the same way for
//! run and approval stores (`lugos-hitl` runs them against its memory stores).

mod support;

use futures::future::BoxFuture;
use lugos_core::{BoxError, ConversationExchange};
use lugos_testing::{
    ContractCase, Deleted, LifecycleShape, ListQueryShape, ManagedConversationStoreShape,
    MemoryConversationStore, Page, PruneQueryShape, ScopeShape,
    conversation_store_lifecycle_contract, managed_memory_conversation_store,
};
use support::{failing, run_case};

fn contract() -> Vec<ContractCase> {
    conversation_store_lifecycle_contract(managed_memory_conversation_store)
}

fn passes(name: &str) {
    assert_eq!(run_case(&contract(), name), Ok(()));
}

/// it(name, run)
#[test]
fn every_case_registered_as_a_test_passes() {
    // Each case is registered as a test of its own below; here, every case the contract lists.
    let cases = contract();
    assert_eq!(cases.len(), 11);
    assert_eq!(failing(&cases), Vec::<String>::new());
}

/// delete: gives ok, then missing; no method reads or lists the deleted unit, and the others are
/// unchanged
#[test]
fn delete_ok_then_missing() {
    passes(
        "delete: gives ok, then missing; no method reads or lists the deleted unit, and the others are unchanged",
    );
}

/// prune: deletes the units last written before `before` and returns their ids; a second
/// identical prune deletes nothing
#[test]
fn prune_before() {
    passes(
        "prune: deletes the units last written before `before` and returns their ids; a second identical prune deletes nothing",
    );
}

/// prune: `limit` bounds the units one prune deletes
#[test]
fn prune_limit() {
    passes("prune: `limit` bounds the units one prune deletes");
}

/// list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last page
/// without a cursor, and each summary only id, updatedAt, labels and a run status
#[test]
fn list_pages() {
    passes(
        "list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last page without a cursor, and each summary only id, updatedAt, labels and a run status",
    );
}

/// list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the
/// matching units
#[test]
fn list_filters() {
    passes(
        "list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the matching units",
    );
}

/// list: a unit written during a traversal is returned at least once, and every other exactly
/// once
#[test]
fn list_during_a_traversal() {
    passes(
        "list: a unit written during a traversal is returned at least once, and every other exactly once",
    );
}

/// list and prune: an invalid limit, cursor or time rejects and changes nothing
#[test]
fn list_and_prune_reject_invalid_queries() {
    passes("list and prune: an invalid limit, cursor or time rejects and changes nothing");
}

/// isolation: the same id under tenants A, B and none names three units, and every read under one
/// tenant returns only its own
#[test]
fn isolation_of_reads() {
    passes(
        "isolation: the same id under tenants A, B and none names three units, and every read under one tenant returns only its own",
    );
}

/// isolation: list, prune and delete under tenant A see and change only its units, and an
/// unscoped list returns only the unscoped units
#[test]
fn isolation_of_the_lifecycle() {
    passes(
        "isolation: list, prune and delete under tenant A see and change only its units, and an unscoped list returns only the unscoped units",
    );
}

/// isolation: the empty tenant rejects
#[test]
fn isolation_empty_tenant() {
    passes("isolation: the empty tenant rejects");
}

/// delete: an append to a deleted conversation starts a conversation of one exchange
#[test]
fn delete_then_append() {
    passes("delete: an append to a deleted conversation starts a conversation of one exchange");
}

/// An application's store whose reads drop the scope: every tenant reads the unscoped table.
struct Forgetful(MemoryConversationStore);

impl LifecycleShape for Forgetful {
    fn delete<'a>(
        &'a self,
        id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Deleted, BoxError>> {
        self.0.delete(id, scope)
    }
    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<String>, BoxError>> {
        self.0.prune(query, scope)
    }
    fn list<'a>(
        &'a self,
        query: &'a ListQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Page, BoxError>> {
        self.0.list(query, scope)
    }
}

impl ManagedConversationStoreShape for Forgetful {
    fn load<'a>(
        &'a self,
        id: &'a str,
        last: usize,
        _scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        ManagedConversationStoreShape::load(&self.0, id, last, &UNSCOPED)
    }
    fn append<'a>(
        &'a self,
        id: &'a str,
        exchange: ConversationExchange,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        ManagedConversationStoreShape::append(&self.0, id, exchange, scope)
    }
}

static UNSCOPED: std::sync::LazyLock<ScopeShape> = std::sync::LazyLock::new(ScopeShape::default);

/// given a store that forgets to pass the tenant to its table, when the contract runs, then the
/// isolation cases fail and name the rule
#[test]
fn a_store_that_forgets_the_tenant_fails_isolation() {
    let failed = failing(&conversation_store_lifecycle_contract(|clock| {
        Forgetful(managed_memory_conversation_store(clock))
    }));
    assert!(failed.contains(
        &"isolation: the same id under tenants A, B and none names three units, and every read under one tenant returns only its own"
            .to_owned()
    ));
    assert!(failed.iter().all(|name| name.starts_with("isolation:")), "{failed:?}");
}
