// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! An in-memory conversation store for offline tests and examples (ADR 0007, section 3), managed
//! (ADR 0017, section 5): it also deletes, prunes and lists conversations, under a tenant scope.

use crate::managed::{
    Deleted, LifecycleShape, ListQueryShape, ManagedConversationStoreShape, Page, PruneQueryShape,
    ScopeShape, SummaryShape, check_prune, page, tenant_of,
};
use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{BoxError, Clock, ConversationExchange, ConversationStore};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};

/// One conversation: its exchanges and its summary.
struct Held {
    exchanges: Vec<ConversationExchange>,
    summary: SummaryShape,
}

/// The conversations of each tenant, in the order their ids were first written.
type Tenants = BTreeMap<Option<String>, Vec<Held>>;

/// A conversation store held in memory; see [`memory_conversation_store`].
pub struct MemoryConversationStore {
    clock: Arc<dyn Clock>,
    tenants: Mutex<Tenants>,
}

impl std::fmt::Debug for MemoryConversationStore {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("MemoryConversationStore").finish_non_exhaustive()
    }
}

struct Zero;

impl Clock for Zero {
    fn now(&self) -> u64 {
        0
    }
}

/// A conversation store held in memory: `load` returns the last `last` exchanges of the id, in
/// append order, and nothing for an unknown id; `append` stores nothing when the id already holds
/// an exchange with the same `run_id`. Its lifecycle methods stamp every conversation with time 0;
/// see [`managed_memory_conversation_store`] for a clock.
#[must_use]
pub fn memory_conversation_store() -> MemoryConversationStore {
    managed_memory_conversation_store(Arc::new(Zero))
}

/// The managed memory conversation store: it also deletes, prunes and lists conversations, each
/// tenant of a scope a partition of its own, the unscoped one included, and a conversation's
/// `updated_at` is the time of its last append, read from `clock`.
#[must_use]
pub fn managed_memory_conversation_store(clock: Arc<dyn Clock>) -> MemoryConversationStore {
    MemoryConversationStore { clock, tenants: Mutex::default() }
}

impl MemoryConversationStore {
    /// Runs `act` on the scope's partition, under the lock, without awaiting.
    fn with<T: Send + 'static>(
        &self,
        scope: &ScopeShape,
        act: impl FnOnce(&mut Vec<Held>, &dyn Clock) -> Result<T, BoxError>,
    ) -> BoxFuture<'static, Result<T, BoxError>> {
        let outcome = tenant_of(scope).map_err(BoxError::from).and_then(|tenant| {
            let mut tenants = self.tenants.lock().unwrap_or_else(PoisonError::into_inner);
            act(tenants.entry(tenant).or_default(), self.clock.as_ref())
        });
        future::ready(outcome).boxed()
    }
}

fn position(held: &[Held], id: &str) -> Option<usize> {
    held.iter().position(|conversation| conversation.summary.id == id)
}

impl LifecycleShape for MemoryConversationStore {
    fn delete<'a>(
        &'a self,
        id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Deleted, BoxError>> {
        self.with(scope, |held, _| {
            Ok(match position(held, id) {
                Some(index) => {
                    held.remove(index);
                    Deleted::Ok
                }
                None => Deleted::Missing,
            })
        })
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<String>, BoxError>> {
        self.with(scope, |held, _| {
            check_prune(query)?;
            let deleted: Vec<String> = held
                .iter()
                .filter(|conversation| conversation.summary.updated_at < query.before)
                .take(query.limit.unwrap_or(usize::MAX))
                .map(|conversation| conversation.summary.id.clone())
                .collect();
            held.retain(|conversation| !deleted.contains(&conversation.summary.id));
            Ok(deleted)
        })
    }

    fn list<'a>(
        &'a self,
        query: &'a ListQueryShape,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Page, BoxError>> {
        self.with(scope, |held, _| {
            let summaries = held.iter().map(|conversation| conversation.summary.clone()).collect();
            Ok(page(summaries, query)?)
        })
    }
}

impl ManagedConversationStoreShape for MemoryConversationStore {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        self.with(scope, |held, _| {
            let exchanges = position(held, conversation_id)
                .map(|index| &held[index].exchanges[..])
                .unwrap_or_default();
            Ok(exchanges[exchanges.len().saturating_sub(last)..].to_vec())
        })
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        let labels = scope.labels.clone();
        self.with(scope, move |held, clock| {
            let index = position(held, conversation_id).unwrap_or_else(|| {
                let id = conversation_id.to_owned();
                let summary = SummaryShape { id, updated_at: 0, labels, status: None };
                held.push(Held { exchanges: Vec::new(), summary });
                held.len() - 1
            });
            let conversation = &mut held[index];
            if conversation.exchanges.iter().all(|stored| stored.run_id != exchange.run_id) {
                conversation.exchanges.push(exchange);
                conversation.summary.updated_at = clock.now();
            }
            Ok(())
        })
    }
}

impl ConversationStore for MemoryConversationStore {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        ManagedConversationStoreShape::load(self, conversation_id, last, unscoped())
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        ManagedConversationStoreShape::append(self, conversation_id, exchange, unscoped())
    }
}

/// The unscoped partition.
fn unscoped() -> &'static ScopeShape {
    static UNSCOPED: ScopeShape = ScopeShape { tenant: None, labels: BTreeMap::new() };
    &UNSCOPED
}
