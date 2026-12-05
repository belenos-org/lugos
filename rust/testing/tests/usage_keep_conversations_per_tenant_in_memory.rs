// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/keep-conversations-per-tenant-in-memory.test.ts
//!
//! Task: keep conversations per tenant in memory, then list, prune and delete them as a retention
//! job or an erasure request would. `managed_memory_conversation_store` is a managed store: each
//! method takes a last scope, and it stamps each conversation with the time of its last append,
//! read from the clock it is given.

use futures::executor::block_on;
use lugos_core::{Clock, ConversationExchange, ErrorCode, LugosError};
use lugos_testing::{
    Deleted, LabelsShape, LifecycleShape, ListQueryShape, ManagedConversationStoreShape, Page,
    PruneQueryShape, ScopeShape, SummaryShape, managed_memory_conversation_store,
    memory_conversation_store,
};
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

/// A clock the test moves.
struct Now(AtomicU64);

impl Clock for Now {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

fn exchange(run_id: &str, input: &str, output: &str) -> ConversationExchange {
    ConversationExchange {
        run_id: run_id.to_owned(),
        input: input.to_owned(),
        output: json!(output),
    }
}

/// given a memory conversation store with a clock, when two tenants append, list, prune and
/// delete, then each tenant sees only its own conversations, and the empty tenant is refused
#[test]
fn two_tenants_append_list_prune_and_delete() {
    block_on(async {
        let clock = Arc::new(Now(AtomicU64::new(100)));
        let store = managed_memory_conversation_store(clock.clone());

        let acme = ScopeShape::tenant("acme").with_labels([("subject", "u1")]);
        let globex = ScopeShape::tenant("globex");
        store.append("support", exchange("run-1", "Hi", "Hello."), &acme).await.unwrap();
        store.append("support", exchange("run-2", "Yo", "Hey."), &globex).await.unwrap();
        clock.0.store(300, Ordering::SeqCst);
        store.append("billing", exchange("run-3", "Bill?", "Sent."), &acme).await.unwrap();

        // The same conversation id under two tenants names two conversations.
        assert_eq!(
            store.load("support", 10, &globex).await.unwrap(),
            vec![exchange("run-2", "Yo", "Hey.")]
        );
        // Labels are written by the first append through a labelled scope; list filters on them.
        let labels: LabelsShape = [("subject".to_owned(), "u1".to_owned())].into();
        let mut query = ListQueryShape::new(10);
        query.labels = labels.clone();
        let page: Page = store.list(&query, &acme).await.unwrap();
        let summaries: Vec<SummaryShape> = page.items;
        let summary = |id: &str, updated_at| SummaryShape {
            id: id.to_owned(),
            updated_at,
            labels: Clone::clone(&labels),
            status: None,
        };
        assert_eq!(summaries, vec![summary("support", 100), summary("billing", 300)]);
        assert_eq!(page.cursor, None);

        // A retention job prunes what was last written before its cut, tenant by tenant.
        let mut cut = PruneQueryShape::new(200);
        cut.limit = Some(100);
        assert_eq!(store.prune(&cut, &acme).await.unwrap(), vec!["support".to_owned()]);
        assert_eq!(store.load("support", 10, &globex).await.unwrap().len(), 1);

        // An erasure deletes by id: ok, then missing. A missing record is a value, not an error.
        let lifecycle: &dyn LifecycleShape = &store;
        assert_eq!(lifecycle.delete("billing", &acme).await.unwrap(), Deleted::Ok);
        assert_eq!(lifecycle.delete("billing", &acme).await.unwrap(), Deleted::Missing);

        // The error met most: a tenant id that is the empty string, often an unset variable.
        let error =
            store.list(&ListQueryShape::new(10), &ScopeShape::tenant("")).await.unwrap_err();
        let error = error.downcast_ref::<LugosError>().map(|error| error.code);
        assert_eq!(error, Some(ErrorCode::ConfigInvalid));

        // Without a clock, the store is the core's conversation store port, unscoped.
        let plain = memory_conversation_store();
        lugos_core::ConversationStore::append(&plain, "support", exchange("run-4", "Hi", "Hello."))
            .await
            .unwrap();
        assert_eq!(
            lugos_core::ConversationStore::load(&plain, "support", 10).await.unwrap().len(),
            1
        );
    });
}
