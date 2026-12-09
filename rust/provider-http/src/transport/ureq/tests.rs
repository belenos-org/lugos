// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The TLS provider of `UreqTransport` (ADR 0022, Q1 as amended on 2026-12-09): aws-lc-rs, whose
//! first key-exchange group is the hybrid post-quantum X25519MLKEM768.

use super::crypto_provider;
use rustls::NamedGroup;

/// The handshake offers X25519MLKEM768 first, then the classical X25519
#[test]
fn the_handshake_prefers_the_hybrid_post_quantum_group() {
    let groups = crypto_provider().kx_groups.iter().map(|group| group.name()).collect::<Vec<_>>();
    assert_eq!(groups.first(), Some(&NamedGroup::X25519MLKEM768));
    assert!(groups.contains(&NamedGroup::X25519));
}
