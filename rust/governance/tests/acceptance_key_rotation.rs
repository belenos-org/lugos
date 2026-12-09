// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/acceptance/key-rotation.test.ts
//!
//! Key rotation on one sealed store (ADR 0017, section 7; ADR 0021, section 6): the ring is read
//! at every operation, so a key that leaves the ring stops opening what it sealed, and opens it
//! again once it is back, while a record sealed under the next key opens throughout.

mod support;

use futures::executor::block_on;
use lugos_core::ConversationExchange;
use lugos_governance::{EncryptOptions, ManagedConversationStoreShape, encrypted};
use lugos_hitl::ScopeShape;
use serde_json::json;
use std::sync::Arc;
use support::keys::{Ring, key, kid_of, refusal};
use support::{conversations, exchange, fixed};

/// given one sealed store whose ring rotates from k1 to k2, when k1 leaves the ring and then comes
/// back, then the record sealed under k1 rejects store_key_unavailable while k1 is gone and opens
/// again once it is back, and the record sealed under k2 opens throughout
#[test]
fn a_key_leaves_the_ring_and_comes_back() {
    let ring = Ring::new(&[("k1", key(1)), ("k2", key(2))], "k1");
    let inner = conversations(fixed(0));
    let store = encrypted(
        inner.clone() as Arc<dyn ManagedConversationStoreShape>,
        EncryptOptions::new(ring.clone()),
    );
    let none = ScopeShape::default();
    let one = |id: &str| exchange(&format!("{id}/1"), &format!("in {id}"), &format!("out {id}"));
    block_on(store.append("a", one("a"), &none)).expect("sealed under k1");
    ring.use_key("k2");
    block_on(store.append("b", one("b"), &none)).expect("sealed under k2");
    let kids = |id: &str| -> Vec<Option<String>> {
        let held = block_on(inner.load(id, 1, &none)).expect("the inner store reads");
        held.iter()
            .flat_map(|exchange| [json!(exchange.input), json!(exchange.output)])
            .map(|field| kid_of(&field))
            .collect()
    };
    let k = |id: &str| Some(id.to_owned());
    assert_eq!([kids("a"), kids("b")], [[k("k1"), k("k1")], [k("k2"), k("k2")]].map(Vec::from));
    let read = |id: &str| block_on(store.load(id, 1, &none));
    let opened = |id: &str| -> Vec<ConversationExchange> { read(id).expect("opens") };
    assert_eq!(opened("a"), [one("a")]);
    assert_eq!(opened("b"), [one("b")]);

    let k1 = ring.remove("k1").expect("k1 was in the ring");
    assert_eq!(refusal(read("a")), "store_key_unavailable");
    assert_eq!(opened("b"), [one("b")]);

    ring.set("k1", k1);
    assert_eq!(opened("a"), [one("a")]);
    assert_eq!(opened("b"), [one("b")]);
}
