// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port the entry M20 added to packages/core/test/acceptance/text-run.test.ts at M21's
//! pin move (ADR 0026 §7).
//!
//! A run input of parts (M20, ADR 0025 §5): images and files in the user message.

mod support;

use futures::executor::block_on;
use lugos_core::{
    Budget, FilePart, ImagePart, Message, RunOptions, StopReason, UserPart, define_agent,
};
use std::sync::Arc;
use support::{ScriptedModel, settings, text};

/// FR-MED1: given one string, then the parts [text, image png data, image webp url, file pdf data
/// with filename, file pdf url], when agent.run(input) runs with a scripted model, then the string
/// gives the same user message as before M20, the parts reach the model request unchanged and in
/// order, and the run ends end
#[test]
fn a_run_from_parts() {
    let model = Arc::new(ScriptedModel::new(vec![text(&["ok"]), text(&["ok"])]));
    let mut options = settings::<()>("a");
    options.instructions = Some("Describe.".to_owned());
    let agent = define_agent(model.clone(), Budget::new(1), options).expect("agent");
    let system = Message::System { content: "Describe.".to_owned() };

    let result = block_on(agent.run("Hello", RunOptions::default()).expect("a run").result());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    let hello = Message::User { content: vec![UserPart::Text { text: "Hello".to_owned() }] };
    assert_eq!(model.sent()[0].messages.to_vec(), [system.clone(), hello]);

    let image = |media_type: &str, data: Option<&str>, url: Option<&str>| {
        let (data, url) = (data.map(str::to_owned), url.map(str::to_owned));
        UserPart::Image(ImagePart { media_type: media_type.to_owned(), data, url })
    };
    let pdf = |filename: Option<&str>, data: Option<&str>, url: Option<&str>| {
        let (filename, data, url) =
            (filename.map(str::to_owned), data.map(str::to_owned), url.map(str::to_owned));
        UserPart::File(FilePart { media_type: "application/pdf".to_owned(), filename, data, url })
    };
    let parts = vec![
        UserPart::Text { text: "What do these show?".to_owned() },
        image(
            "image/png",
            Some(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
            ),
            None,
        ),
        image("image/webp", None, Some("https://example.test/a.webp")),
        pdf(Some("report.pdf"), Some("JVBERi0xLjQK"), None),
        pdf(None, None, Some("https://example.test/report.pdf")),
    ];
    let sent = serde_json::to_string(&parts).expect("JSON");
    let result = block_on(agent.run(parts.clone(), RunOptions::default()).expect("a run").result());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    let user = Message::User { content: parts };
    assert_eq!(model.sent()[1].messages.to_vec(), [system, user]);
    let Message::User { content } = &model.sent()[1].messages[1] else { panic!("a user message") };
    assert_eq!(serde_json::to_string(content).expect("JSON"), sent);
}
