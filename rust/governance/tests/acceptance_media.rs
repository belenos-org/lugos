// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Sealed media stores (FR-PMD12; ADR 0026 §5): `encrypted` seals a conversation whose input is a
//! list of parts and a journal entry whose outcome is `attached`, with no payload in clear, and
//! opens them to the same parts; the reference's sealed media store,
//! `conformance/fixtures/media/sealed.json`, opens to its clear records.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{BoxError, Clock, ConversationExchange, RunRecord, SerializedRunState};
use lugos_governance::{
    CurrentKey, EncryptOptions, KeyRing, ManagedConversationStoreShape, encrypted,
};
use lugos_hitl::{ManagedRunStoreShape, MemoryRunStore, RunRecordOf, ScopeShape};
use lugos_testing::{canonical, fixed_clock};
use serde_json::{Value, json};
use std::sync::Arc;
use support::conversations;
use support::keys::Ring;

fn fixture() -> Value {
    let path =
        format!("{}/../../conformance/fixtures/media/sealed.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON")
}

/// The fixture's one test key.
struct FixtureRing {
    kid: String,
    key: [u8; 32],
}

impl KeyRing for FixtureRing {
    fn current<'a>(&'a self, _: &'a ScopeShape) -> BoxFuture<'a, Result<CurrentKey, BoxError>> {
        future::ready(Ok(CurrentKey::new(&self.kid, self.key))).boxed()
    }

    fn by_id<'a>(
        &'a self,
        id: &'a str,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<[u8; 32]>, BoxError>> {
        future::ready(Ok((id == self.kid).then_some(self.key))).boxed()
    }
}

fn ring(fixture: &Value) -> Arc<FixtureRing> {
    let hex = fixture["key"]["key"].as_str().expect("a hex key");
    let mut key = [0u8; 32];
    for (at, byte) in key.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[2 * at..2 * at + 2], 16).expect("hex");
    }
    let kid = fixture["key"]["kid"].as_str().expect("a key id").to_owned();
    Arc::new(FixtureRing { kid, key })
}

/// The run records and conversations of `stores` read through the inner stores (`sealed`) or
/// through `encrypted` (opened), in the fixture's shape.
fn read(fixture: &Value, keys: Arc<dyn KeyRing>, inner: &Stores, opened: bool) -> Value {
    let none = ScopeShape::default();
    let runs_wrapper = encrypted(
        inner.0.clone() as Arc<dyn ManagedRunStoreShape<Value>>,
        EncryptOptions::new(keys.clone()),
    );
    let talks_wrapper = encrypted(
        inner.1.clone() as Arc<dyn ManagedConversationStoreShape>,
        EncryptOptions::new(keys),
    );
    block_on(async {
        let mut runs = Vec::new();
        for entry in fixture["clear"]["runs"].as_array().expect("runs") {
            let run_id = entry["runId"].as_str().expect("a run id");
            let record = if opened {
                let record =
                    ManagedRunStoreShape::<SerializedRunState>::load(&runs_wrapper, run_id, &none)
                        .await;
                serde_json::to_value(record.expect("opened").expect("a record"))
            } else {
                let record = ManagedRunStoreShape::<Value>::load(&*inner.0, run_id, &none).await;
                serde_json::to_value(record.expect("loaded").expect("a record"))
            };
            runs.push(record.expect("JSON"));
        }
        let mut talks = Vec::new();
        for entry in fixture["clear"]["conversations"].as_array().expect("conversations") {
            let id = entry["conversationId"].as_str().expect("an id");
            let exchanges = if opened {
                ManagedConversationStoreShape::load(&talks_wrapper, id, 100, &none).await
            } else {
                ManagedConversationStoreShape::load(&*inner.1, id, 100, &none).await
            };
            let exchanges = serde_json::to_value(exchanges.expect("read")).expect("JSON");
            talks.push(json!({ "conversationId": id, "exchanges": exchanges }));
        }
        json!({ "runs": runs, "conversations": talks })
    })
}

type Stores = (Arc<MemoryRunStore<Value>>, Arc<support::Conversations>);

fn stores() -> Stores {
    let clock: Arc<dyn Clock> = Arc::new(fixed_clock(1_000, 0));
    (Arc::new(MemoryRunStore::<Value>::managed(clock.clone())), conversations(clock))
}

/// Writes `records`'s runs and conversations into `stores`, through `encrypted` with `keys`, or
/// as they are into the inner stores when `keys` is `None`.
fn write(records: &Value, stores: &Stores, keys: Option<Arc<dyn KeyRing>>) {
    let none = ScopeShape::default();
    block_on(async {
        for run in records["runs"].as_array().expect("runs") {
            let record: RunRecordOf<Value> =
                serde_json::from_value(run.clone()).expect("a run record");
            match &keys {
                Some(keys) => {
                    let sealed = encrypted(
                        stores.0.clone() as Arc<dyn ManagedRunStoreShape<Value>>,
                        EncryptOptions::new(keys.clone()),
                    );
                    let record: RunRecord = serde_json::from_value(run.clone()).expect("a record");
                    ManagedRunStoreShape::<SerializedRunState>::create(&sealed, record, &none).await
                }
                None => ManagedRunStoreShape::<Value>::create(&*stores.0, record, &none).await,
            }
            .expect("created");
        }
        for talk in records["conversations"].as_array().expect("conversations") {
            let id = talk["conversationId"].as_str().expect("an id");
            for exchange in talk["exchanges"].as_array().expect("exchanges") {
                let exchange: ConversationExchange =
                    serde_json::from_value(exchange.clone()).expect("an exchange");
                match &keys {
                    Some(keys) => {
                        let sealed = encrypted(
                            stores.1.clone() as Arc<dyn ManagedConversationStoreShape>,
                            EncryptOptions::new(keys.clone()),
                        );
                        ManagedConversationStoreShape::append(&sealed, id, exchange, &none).await
                    }
                    None => {
                        ManagedConversationStoreShape::append(&*stores.1, id, exchange, &none).await
                    }
                }
                .expect("appended");
            }
        }
    });
}

/// FR-PMD12: given an encrypted store holding a conversation with a parts input and a journal
/// with an attached outcome, and the reference's sealed media store media/sealed.json, when they
/// are sealed and opened, then no payload is in clear in the sealed form, each opens to the same
/// parts, and the reference's store opens to the same records
#[test]
fn sealed_media_stores_open_to_the_same_parts() {
    let fixture = fixture();
    let clear = &fixture["clear"];
    let forbidden = fixture["forbidden"].as_array().expect("the forbidden texts");

    // This port's encrypted, with its own random IVs.
    let keys: Arc<dyn KeyRing> = Ring::one();
    let ours = stores();
    write(clear, &ours, Some(keys.clone()));
    let sealed = read(&fixture, keys.clone(), &ours, false).to_string();
    for text in forbidden {
        assert!(!sealed.contains(text.as_str().expect("a text")), "{text} in {sealed}");
    }
    let journal = &read(&fixture, keys.clone(), &ours, false)["runs"][0]["journal"][0]["outcome"];
    assert_eq!(journal["type"], "attached");
    assert_eq!(journal["content"].as_array().map(Vec::len), Some(1));
    let opened = read(&fixture, keys, &ours, true);
    assert_eq!(canonical(&opened), canonical(clear));

    // The reference's sealed store, as its inner stores hold it.
    let theirs = stores();
    write(&fixture["sealed"], &theirs, None);
    let opened = read(&fixture, ring(&fixture), &theirs, true);
    assert_eq!(canonical(&opened), canonical(clear));
}
