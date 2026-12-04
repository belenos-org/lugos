// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A minimal in-memory conversation store for core tests, which may not use lugos-testing, as the
//! reference's `test/support/conversation-store.ts`.

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ConversationExchange, ConversationStore};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// A call the store received.
#[derive(Debug, Clone, PartialEq)]
pub enum StoreCall {
    Load { id: String, last: usize },
    Append { id: String, exchange: ConversationExchange },
}

/// Runs once an append started; awaited before the exchange is stored.
pub type BeforeAppend = Box<dyn Fn() -> BoxFuture<'static, ()> + Send + Sync>;

/// Which method fails.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fail {
    Load,
    Append,
}

/// The double: it records its calls in `calls` (and in the shared `log`).
#[derive(Default)]
pub struct StoreDouble {
    pub calls: Mutex<Vec<StoreCall>>,
    pub exchanges: Mutex<HashMap<String, Vec<ConversationExchange>>>,
    pub log: Option<Arc<Mutex<Vec<String>>>>,
    pub before_append: Option<BeforeAppend>,
    pub fail: Option<Fail>,
}

/// A store double with no history.
pub fn conversation_store() -> StoreDouble {
    StoreDouble::default()
}

impl StoreDouble {
    /// The calls so far.
    pub fn calls(&self) -> Vec<StoreCall> {
        self.calls.lock().expect("unpoisoned").clone()
    }

    /// The exchanges of conversation `id`.
    pub fn held(&self, id: &str) -> Vec<ConversationExchange> {
        self.exchanges.lock().expect("unpoisoned").get(id).cloned().unwrap_or_default()
    }

    fn note(&self, call: StoreCall, name: &str) {
        self.calls.lock().expect("unpoisoned").push(call);
        if let Some(log) = &self.log {
            log.lock().expect("unpoisoned").push(name.to_owned());
        }
    }
}

impl ConversationStore for StoreDouble {
    fn load<'a>(
        &'a self,
        id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        self.note(StoreCall::Load { id: id.to_owned(), last }, "load");
        let held = self.held(id);
        let failed = self.fail == Some(Fail::Load);
        async move {
            if failed {
                return Err("the store is down".into());
            }
            Ok(held[held.len().saturating_sub(last)..].to_vec())
        }
        .boxed()
    }

    fn append<'a>(
        &'a self,
        id: &'a str,
        exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        self.note(StoreCall::Append { id: id.to_owned(), exchange: exchange.clone() }, "append");
        async move {
            if self.fail == Some(Fail::Append) {
                return Err("the store is down".into());
            }
            if let Some(before) = &self.before_append {
                before().await;
            }
            self.exchanges
                .lock()
                .expect("unpoisoned")
                .entry(id.to_owned())
                .or_default()
                .push(exchange);
            Ok(())
        }
        .boxed()
    }
}
