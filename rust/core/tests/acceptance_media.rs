// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A run from parts (ADR 0025 §5, ADR 0026 §1): a text input gives the user message it gave before
//! M21; parts reach the model request unchanged and in order; a conversation keeps them.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{
    AgentEvent, Budget, Conversation, FilePart, ImagePart, Message, RunInput, RunOptions,
    StopReason, UserPart, define_agent,
};
use std::sync::Arc;
use support::conversation_store::conversation_store;
use support::{ScriptedModel, settings, text};

const PNG_DATA: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

fn said(text: &str) -> UserPart {
    UserPart::Text { text: text.to_owned() }
}

fn image(media_type: &str, data: Option<&str>, url: Option<&str>) -> UserPart {
    UserPart::Image(ImagePart {
        media_type: media_type.to_owned(),
        data: data.map(str::to_owned),
        url: url.map(str::to_owned),
    })
}

fn pdf(filename: Option<&str>, data: Option<&str>, url: Option<&str>) -> UserPart {
    UserPart::File(FilePart {
        media_type: "application/pdf".to_owned(),
        filename: filename.map(str::to_owned),
        data: data.map(str::to_owned),
        url: url.map(str::to_owned),
    })
}

fn stop_reason(events: &[AgentEvent]) -> Option<StopReason> {
    match events.last() {
        Some(AgentEvent::RunFinished { stop_reason, .. }) => Some(*stop_reason),
        _ => None,
    }
}

/// FR-PMD2: given one string, the parts [text, image png data, image webp url, file pdf data with
/// filename, file pdf url], and a conversation whose first run's input holds an image, when run
/// takes each with a scripted model, then the string gives the same user message as before M21,
/// the parts reach the model request unchanged and in order, the run ends end, and the second run's
/// request holds the first input's parts before its own
#[test]
fn a_run_takes_a_text_or_parts_and_a_conversation_keeps_the_parts() {
    let model = Arc::new(ScriptedModel::new(vec![text(&["ok"]), text(&["ok"])]));
    let mut options = settings::<()>("a");
    options.instructions = Some("Describe.".to_owned());
    let agent = define_agent(model.clone(), Budget::new(1), options).expect("agent");
    let system = Message::System { content: "Describe.".to_owned() };

    let events: Vec<AgentEvent> =
        block_on(agent.run("Hello", RunOptions::default()).expect("a run").collect());
    assert_eq!(stop_reason(&events), Some(StopReason::End));
    let hello = Message::User { content: vec![said("Hello")] };
    assert_eq!(model.sent()[0].messages.to_vec(), [system.clone(), hello]);

    let parts = vec![
        said("What do these show?"),
        image("image/png", Some(PNG_DATA), None),
        image("image/webp", None, Some("https://example.test/a.webp")),
        pdf(Some("report.pdf"), Some("JVBERi0xLjQK"), None),
        pdf(None, None, Some("https://example.test/report.pdf")),
    ];
    let sent = serde_json::to_string(&parts).expect("JSON");
    let events: Vec<AgentEvent> =
        block_on(agent.run(parts.clone(), RunOptions::default()).expect("a run").collect());
    assert_eq!(stop_reason(&events), Some(StopReason::End));
    let user = Message::User { content: parts };
    assert_eq!(model.sent()[1].messages.to_vec(), [system.clone(), user.clone()]);
    let Message::User { content } = &model.sent()[1].messages[1] else { panic!("a user message") };
    assert_eq!(serde_json::to_string(content).expect("JSON"), sent);

    // A conversation: the first run's parts come back before the second run's input.
    let store = Arc::new(conversation_store());
    let model = Arc::new(ScriptedModel::new(vec![text(&["A chart."]), text(&["Rising."])]));
    let mut options = settings::<()>("a");
    options.instructions = Some("Describe.".to_owned());
    let agent = define_agent(model.clone(), Budget::new(1), options).expect("agent");
    let first = vec![said("What is this?"), image("image/png", Some(PNG_DATA), None)];
    for input in [RunInput::from(first.clone()), RunInput::from("Which trend?")] {
        let mut run_options = RunOptions::default();
        run_options.conversation = Some(Conversation::new(store.clone(), Some("c1".to_owned())));
        let events: Vec<AgentEvent> =
            block_on(agent.run(input, run_options).expect("a run").collect());
        assert_eq!(stop_reason(&events), Some(StopReason::End));
    }
    let answer = Message::Assistant {
        content: vec![lugos_core::AssistantPart::Text { text: "A chart.".to_owned() }],
    };
    assert_eq!(
        model.sent()[1].messages.to_vec(),
        [
            system,
            Message::User { content: first.clone() },
            answer,
            Message::User { content: vec![said("Which trend?")] },
        ]
    );
    let exchanges = store.exchanges.lock().expect("unpoisoned")["c1"].clone();
    let inputs: Vec<RunInput> = exchanges.into_iter().map(|exchange| exchange.input).collect();
    assert_eq!(inputs, [RunInput::from(first), RunInput::from("Which trend?")]);
}
