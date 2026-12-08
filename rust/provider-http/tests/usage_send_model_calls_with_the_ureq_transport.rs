// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! User task: reach an endpoint without writing a transport. With the feature `ureq`, build a
//! `UreqTransport` and pass it to the provider as any transport: building the transport, the
//! provider and its models sends nothing; the first model call connects. Bound the waits with
//! `with_timeouts`. The exchange itself is checked in `conformance_ureq_transport.rs`, against a
//! loopback server (ADR 0022).
#![cfg(feature = "ureq")]

use lugos_provider_http::{HttpProviderConfig, ModelOptions, UreqTransport, http_provider};
use std::sync::Arc;
use std::time::Duration;

#[test]
fn build_a_provider_over_the_ureq_transport() {
    let transport =
        UreqTransport::with_timeouts(Some(Duration::from_secs(10)), Some(Duration::from_secs(60)));
    let mut config = HttpProviderConfig::new("https://api.example.invalid/v1", Arc::new(transport));
    config.name = "example".to_owned();
    let provider = http_provider(config).expect("a valid configuration");
    let chat = provider.chat("small", ModelOptions::default()).expect("a model");
    assert_eq!(chat.id(), "example:small");
}
