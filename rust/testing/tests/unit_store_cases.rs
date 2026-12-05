// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/contracts/store-cases.test.ts
//!
//! The cases of `approval_store_contract`: a planted store fails the case that names its
//! violation. These guard the contract suite itself (M10 G-2); how an adapter author uses it is
//! in `usage_check_an_approval_store_with_the_contract.rs`. The vector port cases are those of
//! `vector_port_contract`; the class-instance case has no Rust counterpart (a `JournalEntry` is
//! plain data).

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ConversationExchange, ConversationStore};
use lugos_testing::{
    MemoryConversationStore, approval_store_contract, conversation_store_contract,
    memory_conversation_store, run_store_contract, vector_port_contract,
};
use serde_json::Value;
use support::approvals::{Break, MapApprovalStore};
use support::vectors::{Plant as VectorPlant, planted};
use support::{MapRunStore, Plant, failing};

/// fails "%s" for a port that breaks it
#[test]
fn each_vector_port_plant_fails_its_case() {
    let plants = [
        (
            "filter: a query returns only hits whose metadata satisfies every clause",
            VectorPlant::FirstClause,
        ),
        (
            "filter: a missing key never matches, not even null, and values compare strictly",
            VectorPlant::DropsNulls,
        ),
        (
            "filter: a missing key never matches, not even null, and values compare strictly",
            VectorPlant::ComparesLoosely,
        ),
        (
            "replaceDocument: the old chunks disappear and the new ones appear together",
            VectorPlant::DeletesThenInserts,
        ),
        (
            "fingerprint: is the last one stored, and undefined for an unknown or deleted document",
            VectorPlant::KeepsFingerprints,
        ),
        (
            "deleteDocument: removes every chunk of the document, and only those",
            VectorPlant::DeletesNothing,
        ),
        (
            "query: returns at most topK hits, filtered first, by similarity descending, equal similarities by id",
            VectorPlant::FiltersAfterTopK,
        ),
    ];
    for (name, plant) in plants {
        let failed = failing(&vector_port_contract(move || planted(plant)));
        assert!(failed.iter().any(|failed| failed == name), "{plant:?}: {failed:?}");
    }
    // The port that compares with `==` breaks only the strictness case.
    let failed = failing(&vector_port_contract(|| planted(VectorPlant::ComparesLoosely)));
    assert_eq!(
        failed,
        ["filter: a missing key never matches, not even null, and values compare strictly"]
    );
}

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

/// The rule a planted conversation store breaks.
#[derive(Debug, Clone, Copy)]
enum Conversations {
    /// `load` reverses the exchanges.
    Reversed,
    /// `load` gives a JSON output as its text.
    OutputAsText,
    /// `load` ignores `last`.
    IgnoresLast,
    /// `append` writes every exchange to one conversation.
    OneConversation,
    /// `load` of an unknown id gives `conv-1`.
    UnknownGivesAnother,
}

struct PlantedConversations(MemoryConversationStore, Conversations);

impl ConversationStore for PlantedConversations {
    fn load<'a>(
        &'a self,
        id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        async move {
            let last = if matches!(self.1, Conversations::IgnoresLast) { 1_000 } else { last };
            let mut exchanges = self.0.load(id, last).await?;
            match self.1 {
                Conversations::Reversed => exchanges.reverse(),
                Conversations::OutputAsText => {
                    for exchange in &mut exchanges {
                        if !exchange.output.is_string() {
                            exchange.output = Value::String(exchange.output.to_string());
                        }
                    }
                }
                Conversations::UnknownGivesAnother if exchanges.is_empty() => {
                    exchanges = self.0.load("conv-1", last).await?;
                }
                _ => {}
            }
            Ok(exchanges)
        }
        .boxed()
    }

    fn append<'a>(
        &'a self,
        id: &'a str,
        exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        let id = if matches!(self.1, Conversations::OneConversation) { "one" } else { id };
        self.0.append(id, exchange)
    }
}

/// fails "%s" for a store that breaks it
#[test]
fn each_conversation_store_plant_fails_its_case() {
    let whole = "load: returns the exchanges whole, in append order";
    let plants = [
        (whole, Conversations::Reversed),
        (whole, Conversations::OutputAsText),
        ("load: returns the last `last` exchanges, in append order", Conversations::IgnoresLast),
        (
            "load: ids are isolated: each id returns only the exchanges appended to it",
            Conversations::OneConversation,
        ),
        (
            "load: an unknown id returns [], in an empty store and beside other conversations",
            Conversations::UnknownGivesAnother,
        ),
    ];
    for (name, plant) in plants {
        let failed = failing(&conversation_store_contract(move || {
            PlantedConversations(memory_conversation_store(), plant)
        }));
        assert!(failed.iter().any(|failed| failed == name), "{plant:?}: {failed:?}");
    }
}

/// fails the case for %s
#[test]
fn each_run_store_plant_fails_the_case_of_its_rule() {
    let create = "create: stores a new record, which load returns whole";
    let acquire = "acquire: with the current version and a free or expired lease";
    let compare_and_set = "acquire: compare-and-set: a live lease or a stale version";
    let fencing = "write: fencing: after a takeover";
    let ended = "ended: an ended record never changes";
    let journal = "write: a journal entry replaces the one with the same key";
    let concurrent = "write: concurrent writes of distinct journal entries";
    let plants = [
        (Plant::CreateOverwrites, create),
        (Plant::AcquireIgnoresLiveLease, compare_and_set),
        (Plant::AcquireIgnoresStaleVersion, compare_and_set),
        (Plant::AcquireEnded, ended),
        (Plant::AcquireKeepsVersion, acquire),
        (Plant::WriteIgnoresFencing, fencing),
        (Plant::WriteChangesEnded, ended),
        (Plant::AppendsEntries, journal),
        (Plant::DropsOutcome, journal),
        (Plant::DropsAttempt, journal),
        (Plant::ReadsModifiesWrites, concurrent),
    ];
    for (plant, prefix) in plants {
        let failed = failing(&run_store_contract(move || MapRunStore::new(plant)));
        assert!(failed.iter().any(|name| name.starts_with(prefix)), "{plant:?}: {failed:?}");
    }
}
