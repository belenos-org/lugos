// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/history-budget.test.ts
//!
//! A loaded conversation history counts toward max_input_tokens (P9; review of 11 Dec).

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, AssistantPart, Budget, Conversation, ConversationExchange, ConversationStore,
    Message, ModelRequest, RunOptions, StopReason, UserPart, define_agent, request_byte_length,
};
use serde_json::json;
use std::sync::Arc;
use support::conversation_store::conversation_store;
use support::{ScriptedModel, settings, text_turn};

fn user(text: &str) -> Message {
    Message::User { content: vec![UserPart::Text { text: text.to_owned() }] }
}

fn assistant(text: &str) -> Message {
    Message::Assistant { content: vec![AssistantPart::Text { text: text.to_owned() }] }
}

fn input_bound(messages: Vec<Message>) -> u64 {
    let mut request = ModelRequest::default();
    request.messages = messages.into();
    request_byte_length(&request)
}

/// FR-B2: given a conversation whose loaded history makes the request exceed maxInputTokens while
/// the new input alone fits, when the step starts, then the history counts: maxInputTokens equal
/// to requestByteLength of the request with its history calls the model, and one below ends the
/// run with budget without calling the model
#[test]
fn loaded_history_counts_toward_the_input_bound() {
    let answer = "x".repeat(500);
    let messages = vec![user("Remember this."), assistant(&answer), user("Go")];
    let with_history = input_bound(messages.clone());
    assert!(input_bound(vec![user("Go")]) < with_history - 500);
    let run = |max_input: u64| {
        let store = Arc::new(conversation_store());
        let exchange = ConversationExchange {
            run_id: "r0".to_owned(),
            input: "Remember this.".into(),
            output: json!(answer),
        };
        store.exchanges.lock().expect("unpoisoned").insert("c1".to_owned(), vec![exchange]);
        let model = Arc::new(ScriptedModel::new(vec![text_turn(&["ok"], 10, 1)]));
        let mut budget = Budget::new(1);
        budget.max_input_tokens = Some(max_input);
        let agent =
            define_agent(model.clone(), budget, settings::<()>("a")).expect("a valid agent");
        let mut options = RunOptions::default();
        let held: Arc<dyn ConversationStore> = store;
        options.conversation = Some(Conversation::new(held, Some("c1".to_owned())));
        let events: Vec<AgentEvent> =
            block_on(agent.run("Go", options).expect("the run starts").collect());
        (model, events)
    };

    let (model, events) = run(with_history);
    let sent: Vec<Vec<Message>> =
        model.sent().iter().map(|request| request.messages.to_vec()).collect();
    assert_eq!(sent, [messages]);
    assert_eq!(
        events.last(),
        Some(&AgentEvent::RunFinished { stop_reason: StopReason::End, output: Some(json!("ok")) })
    );

    let (model, events) = run(with_history - 1);
    assert_eq!(model.sent().len(), 0);
    assert_eq!(
        events,
        [
            AgentEvent::RunStarted {
                run_id: "id-1".to_owned(),
                agent: "a".to_owned(),
                model: Some("test:scripted".to_owned()),
            },
            AgentEvent::RunFinished { stop_reason: StopReason::Budget, output: None },
        ]
    );
}
