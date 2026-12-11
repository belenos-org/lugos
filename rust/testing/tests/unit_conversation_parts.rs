// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A conversation store keeps an exchange whose input is a list of parts, media included, whole
//! (ADR 0025 §5, ADR 0026 §5): the contract's case of whole exchanges holds one, so it passes on
//! the memory store and fails on a planted store that keeps a text input only. The port of
//! `packages/testing/test/contracts/conversation-parts.test.ts` (M20) is
//! `unit_conversation_parts_contract.rs`.

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ConversationExchange, ConversationStore, RunInput, UserPart};
use lugos_testing::{
    MemoryConversationStore, conversation_store_contract, memory_conversation_store,
};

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

/// FR-PMD13: given the conversation store contract with its parts-input exchange and a planted
/// store that stores the input as text, when the contract runs, then the memory store passes and
/// the planted store fails on that case
#[test]
fn the_contract_holds_a_parts_input_exchange() {
    let cases = conversation_store_contract(memory_conversation_store);
    let whole = cases.iter().find(|case| case.name == WHOLE).expect("the case of whole exchanges");
    assert_eq!(futures::executor::block_on(whole.run()), Ok(()));
    let planted = conversation_store_contract(|| TextOnly(memory_conversation_store()));
    let whole =
        planted.iter().find(|case| case.name == WHOLE).expect("the case of whole exchanges");
    let failure = futures::executor::block_on(whole.run()).expect_err("the planted store fails");
    assert!(failure.contains("load"), "{failure}");
    let others: Vec<_> = planted.iter().filter(|case| case.name != WHOLE).collect();
    assert!(others.iter().all(|case| futures::executor::block_on(case.run()).is_ok()));
}
