// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `lugos_testing`'s transports are a `lugos_core::HttpTransport`: `connect_a2a` takes a network
//! denial or a cassette transport as is, with no adapter (follow-up `lugos-9tm.13`).

use futures::executor::block_on;
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_testing::{RecordReplayOptions, deny_network, record_replay};
use std::sync::Arc;

const URL: &str = "http://agent.test";
const CARD: &str = "http://agent.test/.well-known/agent-card.json";

/// a network denial and a cassette transport are passed to connect_a2a as they are; with no
/// network and no cassette, it fails a2a_unavailable at the card
#[test]
fn the_test_transports_are_a2a_transports() {
    let denial = deny_network();
    let refused = block_on(connect_a2a(A2aOptions::<()>::new(URL, Arc::new(denial.clone()))))
        .err()
        .expect("refused");
    assert_eq!(refused.code(), "a2a_unavailable");
    let targets: Vec<String> =
        denial.attempts().into_iter().map(|attempt| attempt.target).collect();
    assert_eq!(targets, [CARD]);

    let mut options = RecordReplayOptions::default();
    options.dir = "no/such/folder".into();
    let replay = Arc::new(record_replay(options));
    let missing = block_on(connect_a2a(A2aOptions::<()>::new(URL, replay))).err().expect("refused");
    assert_eq!(missing.code(), "a2a_unavailable");
}
