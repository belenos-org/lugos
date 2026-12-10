// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port the entry M20 added to packages/core/test/acceptance/conversation.test.ts at
//! M21's pin move (ADR 0026 §7).
//!
//! A conversation whose run input holds parts (M20, ADR 0025 §5).

mod support;

use futures::executor::block_on;
use lugos_core::{
    AssistantPart, Budget, Conversation, ConversationExchange, ImagePart, Message, RunInput,
    RunOptions, UserPart, define_agent,
};
use serde_json::json;
use std::sync::Arc;
use support::conversation_store::{StoreDouble, conversation_store};
use support::{ScriptedModel, settings, text};

fn in_conversation(store: &Arc<StoreDouble>, id: &str) -> RunOptions {
    let mut options = RunOptions::default();
    options.conversation = Some(Conversation::new(store.clone(), Some(id.to_owned())));
    options
}

/// FR-MED10: given a conversation whose first run input holds an image, when the second run
/// starts, then its request holds the first input’s parts before its own input, the store keeps
/// them, and a text exchange is unchanged
#[test]
fn conversations_of_parts() {
    let store = Arc::new(conversation_store());
    let turns = vec![text(&["A chart."]), text(&["Rising."]), text(&["Hi."])];
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = settings::<()>("a");
    options.instructions = Some("Describe.".to_owned());
    let agent = define_agent(model.clone(), Budget::new(1), options).expect("agent");
    let png = UserPart::Image(ImagePart {
        media_type: "image/png".to_owned(),
        data: Some("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==".to_owned()),
        url: None,
    });
    let first = vec![UserPart::Text { text: "What is this?".to_owned() }, png];

    block_on(agent.run(first.clone(), in_conversation(&store, "c1")).expect("a run").result());
    block_on(agent.run("Which trend?", in_conversation(&store, "c1")).expect("a run").result());
    let said = |text: &str| vec![UserPart::Text { text: text.to_owned() }];
    assert_eq!(
        model.sent()[1].messages.to_vec(),
        [
            Message::System { content: "Describe.".to_owned() },
            Message::User { content: first.clone() },
            Message::Assistant {
                content: vec![AssistantPart::Text { text: "A chart.".to_owned() }]
            },
            Message::User { content: said("Which trend?") },
        ]
    );
    let inputs: Vec<RunInput> =
        store.held("c1").into_iter().map(|exchange| exchange.input).collect();
    assert_eq!(inputs, [RunInput::from(first), RunInput::from("Which trend?")]);

    // A text exchange keeps its string input, and comes back as one text part.
    block_on(agent.run("Hello", in_conversation(&store, "c2")).expect("a run").result());
    let hello = ConversationExchange {
        run_id: "id-5".to_owned(),
        input: RunInput::from("Hello"),
        output: json!("Hi."),
    };
    assert_eq!(store.held("c2"), [hello]);
}
