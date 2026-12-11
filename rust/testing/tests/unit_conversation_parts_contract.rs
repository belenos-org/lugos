// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port `packages/testing/test/contracts/conversation-parts.test.ts` at M21's pin move
//! (ADR 0026 §7).
//!
//! A conversation store keeps an exchange whose input is a list of parts, media included, whole
//! (ADR 0025 §5, ADR 0026 §5): the contract passes on the memory store, and a planted store that
//! keeps a text input only fails the case of whole exchanges alone.

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ConversationExchange, ConversationStore, RunInput, UserPart};
use lugos_testing::{
    MemoryConversationStore, conversation_store_contract, memory_conversation_store,
};
use support::failing;

const WHOLE: &str = "load: returns the exchanges whole, in append order";

/// A store written for text inputs: it keeps the text of an input of parts.
struct TextOnly(MemoryConversationStore);

impl ConversationStore for TextOnly {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        self.0.load(conversation_id, last)
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        mut exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        if let RunInput::Parts(parts) = &exchange.input {
            let text = parts
                .iter()
                .map(|part| match part {
                    UserPart::Text { text } => text.as_str(),
                    _ => "",
                })
                .collect::<String>();
            exchange.input = RunInput::Text(text);
        }
        async move { self.0.append(conversation_id, exchange).await }.boxed()
    }
}

/// FR-MED10: given conversationStoreContract, when it runs against memoryConversationStore and
/// against a planted store that keeps a text input only, then the memory store passes every case,
/// and the planted store fails the case of whole exchanges alone
#[test]
fn the_memory_store_passes_and_a_text_only_store_fails_the_whole_case() {
    assert_eq!(
        failing(&conversation_store_contract(memory_conversation_store)),
        Vec::<String>::new()
    );
    let planted = conversation_store_contract(|| TextOnly(memory_conversation_store()));
    assert_eq!(failing(&planted), vec![WHOLE.to_owned()]);
}
