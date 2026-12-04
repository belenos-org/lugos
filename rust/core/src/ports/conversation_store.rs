// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The conversation store port.

use super::BoxError;
use crate::domain::run_state::ConversationExchange;
use futures::future::BoxFuture;

/// Stores conversations as exchanges, so that a loaded history always starts with a user message.
/// `load` returns the last `last` exchanges in append order, none for an unknown id; ids are
/// isolated from one another, and one `append` stores its exchange whole or not at all. An
/// `append` whose `exchange.run_id` the conversation already holds stores nothing and succeeds,
/// so that an append repeated after a crash keeps one exchange per run (ADR 0008, section 6).
pub trait ConversationStore: Send + Sync {
    /// The last `last` exchanges of a conversation, in append order.
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>>;

    /// Appends one exchange to a conversation.
    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>>;
}
