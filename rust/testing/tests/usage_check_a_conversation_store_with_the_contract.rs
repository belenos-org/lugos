// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/check-a-conversation-store-with-the-contract.test.ts
//!
//! Task: check the conversation store your application writes (a database table, a file) with
//! `conversation_store_contract`. `make_store()` returns a fresh, empty store. The memory store
//! of the reference is in the second wave (M15 T21); here a store over a map, written in the
//! tests' support (`MapConversationStore`), plays its part and passes, and each broken store fails
//! at least one case, named after the rule it broke.

mod support;

use futures::executor::block_on;
use lugos_core::{ConversationExchange, ConversationStore};
use lugos_testing::{ContractCase, conversation_store_contract};
use serde_json::{Value, json};
use support::{Conversations, MapConversationStore, failing, run_case};

fn cases() -> Vec<ContractCase> {
    conversation_store_contract(|| MapConversationStore::new(Conversations::None))
}

fn exchange(run_id: &str, input: &str, output: Value) -> ConversationExchange {
    ConversationExchange { run_id: run_id.to_owned(), input: input.to_owned(), output }
}

/// it(name, run)
#[test]
fn every_case_registered_as_a_test_passes() {
    // Each case is registered as a test of its own below; here, every case the contract lists.
    assert_eq!(cases().len(), 5);
    assert_eq!(failing(&cases()), Vec::<String>::new());
}

/// load: returns the exchanges whole, in append order
#[test]
fn load_whole_in_append_order() {
    assert_eq!(run_case(&cases(), "load: returns the exchanges whole, in append order"), Ok(()));
}

/// load: returns the last `last` exchanges, in append order
#[test]
fn load_the_last_exchanges() {
    assert_eq!(
        run_case(&cases(), "load: returns the last `last` exchanges, in append order"),
        Ok(())
    );
}

/// load: ids are isolated: each id returns only the exchanges appended to it
#[test]
fn load_ids_are_isolated() {
    let name = "load: ids are isolated: each id returns only the exchanges appended to it";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// load: an unknown id returns [], in an empty store and beside other conversations
#[test]
fn load_an_unknown_id() {
    let name = "load: an unknown id returns [], in an empty store and beside other conversations";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// append: an exchange with the same runId as a stored one stores nothing, and the first is kept
#[test]
fn append_the_same_run_id() {
    let name = "append: an exchange with the same runId as a stored one stores nothing, and the first is kept";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// FR-CV5: given conversationStoreContract, when it runs against memoryConversationStore, and
/// against planted stores that ignore `last`, return exchanges out of order, or mix two ids, then
/// the memory store passes: append order kept, the last `last` exchanges returned, ids isolated,
/// `[]` for an unknown id. Each planted store fails at least one case
#[test]
fn the_store_passes_and_planted_stores_fail() {
    let names: Vec<String> = cases().into_iter().map(|case| case.name).collect();
    let fragments =
        ["append order", "last `last` exchanges", "ids are isolated", "unknown id", "same runId"];
    assert_eq!(names.len(), fragments.len());
    for (name, fragment) in names.iter().zip(fragments) {
        assert!(name.contains(fragment), "{name}");
    }
    assert_eq!(failing(&cases()), Vec::<String>::new());

    let planted =
        |plant| failing(&conversation_store_contract(move || MapConversationStore::new(plant)));
    let ignoring_last = planted(Conversations::IgnoresLast);
    assert_eq!(ignoring_last.len(), 1);
    assert!(ignoring_last[0].starts_with("load: returns the last `last` exchanges"));
    assert!(!planted(Conversations::Reversed).is_empty());
    assert!(!planted(Conversations::MixesIds).is_empty());
}

/// FR-IK7: given conversationStoreContract, when it runs against `memoryConversationStore`, and
/// against a planted store that stores a second exchange with the same `runId`, then the memory
/// store passes, keeping one exchange per `runId` and the first one's content; the planted store
/// fails the duplicate case
#[test]
fn one_exchange_per_run_id() {
    let store = MapConversationStore::new(Conversations::None);
    let append = |id, exchange| block_on(store.append(id, exchange)).expect("appended");
    append("conv-1", exchange("run-1", "first", json!("kept")));
    append("conv-1", exchange("run-2", "Score?", json!({ "score": 3 })));
    append("conv-2", exchange("run-3", "Yo", json!("Hey.")));
    // A commit retried after a crash appends run-1 again, behind run-2: the first is kept.
    append("conv-1", exchange("run-1", "retry", json!("dropped")));
    let load = |id, last| block_on(store.load(id, last)).expect("loaded");
    assert_eq!(
        load("conv-1", 10),
        [
            exchange("run-1", "first", json!("kept")),
            exchange("run-2", "Score?", json!({ "score": 3 }))
        ]
    );
    assert_eq!(load("conv-1", 1), [exchange("run-2", "Score?", json!({ "score": 3 }))]);
    assert_eq!(load("conv-2", 10), [exchange("run-3", "Yo", json!("Hey."))]);
    assert_eq!(load("conv-3", 10), []);

    // The error a store author meets most: a commit retried after a crash stores twice.
    let failed = failing(&conversation_store_contract(|| {
        MapConversationStore::new(Conversations::AppendsDuplicates)
    }));
    assert_eq!(
        failed,
        [
            "append: an exchange with the same runId as a stored one stores nothing, and the first is kept"
        ]
    );
}
