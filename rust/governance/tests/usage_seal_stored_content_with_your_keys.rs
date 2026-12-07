// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/usage/seal-stored-content-with-your-keys.test.ts
//!
//! Task: keep conversation content sealed in your database with your own keys. `encrypted` wraps a
//! managed store: it seals content on the way in and opens it on the way out, while ids, times and
//! labels stay clear so that the store can still filter and order. Rotation needs no migration:
//! new writes use the current key, older values open by their key id.

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{BoxError, ConversationExchange};
use lugos_governance::{
    CipherError, CurrentKey, EncryptOptions, Encrypted, KeyRing, ManagedConversationStoreShape,
    encrypted,
};
use lugos_hitl::{ManagedRunStoreShape, MemoryRunStore, ScopeShape};
use lugos_testing::{fixed_clock, managed_memory_conversation_store};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// Keys by id, and the id of the key that seals.
#[derive(Default)]
struct Ring {
    keys: Mutex<HashMap<String, [u8; 32]>>,
    current: Mutex<String>,
}

impl KeyRing for Ring {
    fn current<'a>(&'a self, _: &'a ScopeShape) -> BoxFuture<'a, Result<CurrentKey, BoxError>> {
        let id = self.current.lock().expect("unpoisoned").clone();
        let current = match self.keys.lock().expect("unpoisoned").get(&id) {
            Some(key) => Ok(CurrentKey::new(&id, *key)),
            None => Err(format!("no key {id}").into()),
        };
        future::ready(current).boxed()
    }

    fn by_id<'a>(
        &'a self,
        id: &'a str,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<[u8; 32]>, BoxError>> {
        future::ready(Ok(self.keys.lock().expect("unpoisoned").get(id).copied())).boxed()
    }
}

/// Your adapter: a conversation table whose content slots hold envelopes. Here, `lugos-testing`'s
/// memory store.
struct Database(lugos_testing::MemoryConversationStore);

impl lugos_hitl::LifecycleShape for Database {
    fn delete<'a>(
        &'a self,
        _: &'a str,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<lugos_hitl::Deleted, BoxError>> {
        future::ready(Ok(lugos_hitl::Deleted::Missing)).boxed()
    }

    fn prune<'a>(
        &'a self,
        _: &'a lugos_hitl::PruneQueryShape,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<String>, BoxError>> {
        future::ready(Ok(vec![])).boxed()
    }

    fn list<'a>(
        &'a self,
        _: &'a lugos_hitl::ListQueryShape,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<lugos_hitl::Page, BoxError>> {
        future::ready(Ok(lugos_hitl::Page::default())).boxed()
    }
}

impl ManagedConversationStoreShape for Database {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        lugos_core::ConversationStore::load(&self.0, conversation_id, last)
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        lugos_core::ConversationStore::append(&self.0, conversation_id, exchange)
    }
}

fn exchange(run_id: &str, input: &str, output: &str) -> ConversationExchange {
    ConversationExchange {
        run_id: run_id.to_owned(),
        input: input.to_owned(),
        output: json!(output),
    }
}

/// given a conversation store wrapped with encrypted and a key ring that rotates, when exchanges
/// are appended before and after the rotation, then they read back in clear, the database holds no
/// content, and a value moved to another conversation is refused
#[test]
fn seal_stored_content_with_your_keys() {
    let ring = Arc::new(Ring::default());
    ring.keys.lock().expect("unpoisoned").insert("2026-1".to_owned(), [7; 32]);
    *ring.current.lock().expect("unpoisoned") = "2026-1".to_owned();
    let options = EncryptOptions::new(ring.clone());

    // `database` stands for your adapter; the application only ever uses `conversations`.
    let clock = Arc::new(fixed_clock(0, 0));
    let database = Arc::new(Database(managed_memory_conversation_store(clock.clone())));
    let conversations: Encrypted<dyn ManagedConversationStoreShape> =
        encrypted(database.clone() as Arc<dyn ManagedConversationStoreShape>, options.clone());
    let none = ScopeShape::default();
    block_on(async {
        let first = exchange("r1", "My card ends 4242.", "Noted.");
        conversations.append("ada/1", first, &none).await.expect("appended");

        // Rotate: the new key seals new writes, the old one still opens old values.
        ring.keys.lock().expect("unpoisoned").insert("2026-2".to_owned(), [8; 32]);
        *ring.current.lock().expect("unpoisoned") = "2026-2".to_owned();
        let second = exchange("r2", "Thanks.", "You are welcome.");
        conversations.append("ada/1", second, &none).await.expect("appended");

        assert_eq!(
            conversations.load("ada/1", 10, &none).await.expect("read"),
            vec![
                exchange("r1", "My card ends 4242.", "Noted."),
                exchange("r2", "Thanks.", "You are welcome.")
            ],
        );
        let stored = database.load("ada/1", 10, &none).await.expect("read");
        assert!(!serde_json::to_string(&stored).expect("JSON").contains("4242"));
        let ids: Vec<&str> = stored.iter().map(|exchange| exchange.run_id.as_str()).collect();
        assert_eq!(ids, ["r1", "r2"]);

        // Each sealed value is bound to its place: copied into another conversation, it does not
        // open.
        database.append("bob/1", stored[0].clone(), &none).await.expect("appended");
        let refused = conversations.load("bob/1", 1, &none).await.expect_err("refused");
        let code = refused.downcast_ref::<CipherError>().map(CipherError::code);
        assert_eq!(code, Some("store_decrypt_failed"));
    });

    // Run and approval stores are wrapped the same way, over inner stores typed to hold sealed
    // values: `MemoryRunStore::<Value>` here, your run table in production.
    let inner = Arc::new(MemoryRunStore::<Value>::managed(clock));
    let runs = encrypted(inner as Arc<dyn ManagedRunStoreShape<Value>>, options);
    let runs: Arc<dyn ManagedRunStoreShape> = Arc::new(runs);
    assert!(block_on(runs.load("r1", &none)).expect("read").is_none());
}
