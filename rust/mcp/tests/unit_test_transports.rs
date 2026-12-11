// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `lugos_testing`'s transports are a `lugos_core::HttpTransport`: `connect_mcp` takes a network
//! denial or a cassette transport as is, with no adapter (follow-up `lugos-9tm.13`).

use futures::executor::block_on;
use lugos_mcp::{McpOptions, connect_mcp};
use lugos_testing::{RecordReplayOptions, deny_network, record_replay};
use std::sync::Arc;

const URL: &str = "http://mcp.test/mcp";

/// a network denial and a cassette transport are passed to connect_mcp as they are; with no
/// network and no cassette, it fails mcp_unavailable with the transport's error
#[test]
fn the_test_transports_are_mcp_transports() {
    let denial = deny_network();
    let refused = block_on(connect_mcp(McpOptions::<()>::new(URL, Arc::new(denial.clone()))))
        .err()
        .expect("refused");
    assert_eq!(refused.code(), "mcp_unavailable");
    assert!(refused.message().contains("denyNetwork: fetch to"), "{}", refused.message());
    assert!(!denial.attempts().is_empty());
    assert!(denial.attempts().iter().all(|attempt| attempt.target == URL));

    let mut options = RecordReplayOptions::default();
    options.dir = "no/such/folder".into();
    let replay = Arc::new(record_replay(options));
    let missing = block_on(connect_mcp(McpOptions::<()>::new(URL, replay))).err().expect("refused");
    assert_eq!(missing.code(), "mcp_unavailable");
    assert!(missing.message().contains("recordReplay: no cassette"), "{}", missing.message());
}
