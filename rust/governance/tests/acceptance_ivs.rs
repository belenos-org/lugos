// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT14 (M18; ADR 0021, section 6): every IV comes from the OS, through `getrandom`; no
//! public item of `lugos-governance` takes an IV (`rust/api/governance.txt`), and a key is a
//! `[u8; 32]`, so a key of another length cannot be written (divergence D-41).

mod support;

use futures::executor::block_on;
use lugos_core::{ConversationExchange, RunInput};
use lugos_governance::{EncryptOptions, ManagedConversationStoreShape, encrypted};
use lugos_hitl::ScopeShape;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::Arc;
use support::keys::{Ring, unbase64url};
use support::{conversations, fixed};

/// FR-PRT14: given 1,000 values sealed under one key in Rust, when the IVs are collected, then the
/// IVs are all distinct and 12 bytes long, and no public API accepts an IV
#[test]
fn distinct_ivs() {
    let database = conversations(fixed(0));
    let store = encrypted(
        database.clone() as Arc<dyn ManagedConversationStoreShape>,
        EncryptOptions::new(Ring::one()),
    );
    let none = ScopeShape::default();
    block_on(async {
        for index in 0..500 {
            let exchange = ConversationExchange {
                run_id: format!("r{index}"),
                input: "the same input".into(),
                output: json!("the same output"),
            };
            store.append("c", exchange, &none).await.expect("appended");
        }
    });
    let stored = block_on(database.load("c", 1_000, &none)).expect("loaded");
    let mut ivs = BTreeSet::new();
    for exchange in &stored {
        let RunInput::Text(text) = &exchange.input else { panic!("a sealed input is a text") };
        let input: Value = serde_json::from_str(text).expect("an envelope's text");
        for envelope in [&input, &exchange.output] {
            let iv = unbase64url(envelope["iv"].as_str().expect("an IV"));
            assert_eq!(iv.len(), 12);
            ivs.insert(iv);
        }
    }
    assert_eq!((stored.len(), ivs.len()), (500, 1_000));
}
