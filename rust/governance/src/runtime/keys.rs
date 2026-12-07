// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The caller's key ring (ADR 0017, section 7; ADR 0021, section 6). Keys are read at every
//! operation, never cached, generated or stored by lugos.

use futures::future::BoxFuture;
use lugos_core::BoxError;
use lugos_hitl::ScopeShape;
use std::fmt;

/// The key that seals: its id, written in clear in each envelope, and its 32 bytes, an
/// AES-256-GCM key.
#[derive(Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct CurrentKey {
    /// The key's id.
    pub id: String,
    /// The key.
    pub key: [u8; 32],
}

impl CurrentKey {
    /// The key `key` under the id `id`.
    #[must_use]
    pub fn new(id: &str, key: [u8; 32]) -> Self {
        Self { id: id.to_owned(), key }
    }
}

impl fmt::Debug for CurrentKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("CurrentKey").field("id", &self.id).finish_non_exhaustive()
    }
}

/// The caller's keys, raw 32-byte AES-256-GCM keys. `current` gives the key that seals, with its
/// id; `by_id` the key that opens a value sealed under that id, or `None`. Both receive the
/// operation's scope: choose keys by tenant or by key id, never by record labels.
pub trait KeyRing: Send + Sync {
    /// The key that seals under `scope`, with its id.
    fn current<'a>(&'a self, scope: &'a ScopeShape) -> BoxFuture<'a, Result<CurrentKey, BoxError>>;

    /// The key with the id `id`, if the ring holds it.
    fn by_id<'a>(
        &'a self,
        id: &'a str,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<[u8; 32]>, BoxError>>;
}
