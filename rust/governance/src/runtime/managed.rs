// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Managed stores (ADR 0017, sections 2 to 4): adapters of the core store ports that also
//! delete, prune and list their records, under an optional tenant scope. The run and approval
//! shapes are `lugos-hitl`'s; the conversation shape is declared here, with the JSON forms of
//! `lugos-testing`'s, which declares it for its memory conversation store.

use futures::future::BoxFuture;
use lugos_core::{BoxError, ConversationExchange};
use lugos_hitl::{LifecycleShape, ManagedApprovalStoreShape, ManagedRunStoreShape, ScopeShape};

/// A conversation store that also deletes, prunes and lists, by conversation.
pub trait ManagedConversationStoreShape: LifecycleShape {
    /// The last `last` exchanges of a conversation, oldest first.
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>>;

    /// Appends an exchange to a conversation.
    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
        scope: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<(), BoxError>>;
}

/// The kind of a managed store, as its entries name it: implemented by the three managed store
/// shapes as trait objects, which [`crate::audited`] wraps.
pub trait ManagedKind {
    /// `run`, `approval` or `conversation`.
    const KIND: &'static str;
}

impl ManagedKind for dyn ManagedRunStoreShape {
    const KIND: &'static str = "run";
}

impl ManagedKind for dyn ManagedApprovalStoreShape {
    const KIND: &'static str = "approval";
}

impl ManagedKind for dyn ManagedConversationStoreShape {
    const KIND: &'static str = "conversation";
}
