// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port packages/core/test/usage/send-an-image-or-a-pdf-to-a-model.test.ts at M21's pin
//! move (ADR 0026 §7).
//!
//! Task: ask a model about an image and a PDF: the run input is a list of parts, text, image parts
//! and file parts, inline as base64 or by an https URL that the provider fetches (lugos never
//! fetches it). A faulty part is refused before any model call. The input-token bound counts each
//! media part as `budget.media_tokens`, `MEDIA_TOKENS` by default: an estimate.
//!
//! The model is a `ModelPort` written here, which records each request; a real application passes
//! a provider adapter, which maps the parts to its wire format. The Rust types hold any media type
//! string, so an SVG image compiles and is refused when the run starts, as the reference refuses
//! a part its types let through.

use futures::StreamExt;
use futures::executor::block_on;
use futures::stream::{self, BoxStream};
use lugos_core::{
    AgentOptions, Budget, ErrorCode, FilePart, FinishReason, History, ImagePart, MEDIA_TOKENS,
    Message, ModelPort, ModelRequest, ModelStreamPart, RunInput, RunOptions, StopReason,
    UnifiedFinishReason, UserPart, define_agent, request_byte_length, request_byte_length_with,
};
use std::sync::{Arc, Mutex};

/// A model that answers `answer` and records each request.
struct RecordingModel {
    answer: String,
    requests: Mutex<Vec<ModelRequest>>,
}

fn recording_model(answer: &str) -> Arc<RecordingModel> {
    Arc::new(RecordingModel { answer: answer.to_owned(), requests: Mutex::new(Vec::new()) })
}

impl ModelPort for RecordingModel {
    fn id(&self) -> &str {
        "test:recording"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.requests.lock().expect("unpoisoned").push(request);
        let finish = FinishReason { unified: UnifiedFinishReason::Stop, raw: None };
        stream::iter([
            ModelStreamPart::TextDelta { delta: self.answer.clone() },
            ModelStreamPart::Finish { finish_reason: finish, usage: None },
        ])
        .boxed()
    }
}

impl RecordingModel {
    fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().expect("unpoisoned").clone()
    }
}

/// A real 1×1 PNG, base64-encoded: `data` is padded base64, without a `data:` prefix.
fn chart() -> UserPart {
    UserPart::Image(ImagePart {
        media_type: "image/png".to_owned(),
        data: Some("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==".to_owned()),
        url: None,
    })
}

/// A PDF by URL: the provider fetches it, so the URL persists in checkpoints and conversations.
fn report() -> UserPart {
    UserPart::File(FilePart {
        media_type: "application/pdf".to_owned(),
        filename: Some("report.pdf".to_owned()),
        data: None,
        url: Some("https://files.example.test/report.pdf".to_owned()),
    })
}

fn options(name: &str) -> AgentOptions {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options
}

/// given a run input of a text part, an inline PNG and a PDF by URL, when the agent runs, then the
/// model request holds the parts in order and the run ends; a faulty part throws LugosConfigError
/// naming its index and rule, before any model call
#[test]
fn a_run_input_of_parts_reaches_the_model_and_a_faulty_part_is_refused() {
    let model = recording_model("Sales rise; the report agrees.");
    let agent = define_agent(model.clone(), Budget::new(1), options("analyst")).expect("agent");
    let input = vec![
        UserPart::Text { text: "Does the chart match the report?".to_owned() },
        chart(),
        report(),
    ];

    let result = block_on(agent.run(input.clone(), RunOptions::default()).expect("a run").result());

    assert_eq!(result.output, Some("Sales rise; the report agrees.".into()));
    let sent: History = vec![Message::User { content: input }].into();
    assert_eq!(model.requests()[0].messages, sent);
    // A string input is still one text part.
    assert_eq!(RunInput::from("Hello").parts(), [UserPart::Text { text: "Hello".to_owned() }]);

    // What a user meets most: a URL that is not https, or a media type no provider takes.
    let plain = UserPart::Image(ImagePart {
        media_type: "image/png".to_owned(),
        data: None,
        url: Some("http://example.test/a.png".to_owned()),
    });
    let svg = UserPart::Image(ImagePart {
        media_type: "image/svg+xml".to_owned(),
        data: Some("AAAA".to_owned()),
        url: None,
    });
    for (part, rule) in [
        (plain, "run input part 1: url must be an absolute https: URL"),
        (svg, "run input part 1: an image's mediaType must be image/png"),
    ] {
        let before = model.requests().len();
        let look = UserPart::Text { text: "Look.".to_owned() };
        let Err(refused) = agent.run(vec![look, part], RunOptions::default()) else {
            panic!("the faulty part was accepted")
        };
        assert_eq!(refused.code, ErrorCode::ConfigInvalid);
        assert_eq!(refused.name(), "LugosConfigError");
        assert!(refused.message.contains(rule), "{}", refused.message);
        assert_eq!(model.requests().len(), before);
    }
}

/// given max_input_tokens 5,000 and an inline image, when the bound is counted, then the image
/// counts MEDIA_TOKENS (2,000) or the budget's media_tokens, not the length of its base64, and a
/// run whose estimate passes the limit stops with budget before any model call
#[test]
fn a_media_part_counts_media_tokens_toward_the_input_bound() {
    let mut request = ModelRequest::default();
    request.messages = vec![Message::User { content: vec![chart()] }].into();
    let without_data = r#"{"messages":[{"role":"user","content":[{"type":"image","mediaType":"image/png"}]}],"tools":[],"toolChoice":"auto","responseFormat":{"type":"text"}}"#;
    let text = without_data.len() as u64;

    assert_eq!(MEDIA_TOKENS, 2000);
    assert_eq!(request_byte_length(&request), text + MEDIA_TOKENS);
    assert_eq!(request_byte_length_with(&request, 6000), text + 6000);

    let fits = recording_model("A single pixel.");
    let mut budget = Budget::new(1);
    budget.max_input_tokens = Some(5000);
    let agent = define_agent(fits, budget, options("viewer")).expect("agent");
    let result = block_on(agent.run(vec![chart()], RunOptions::default()).expect("run").result());
    assert_eq!(result.stop_reason, Some(StopReason::End));

    let heavy = recording_model("never sent");
    budget.media_tokens = Some(6000);
    let strict = define_agent(heavy.clone(), budget, options("viewer")).expect("agent");
    let result = block_on(strict.run(vec![chart()], RunOptions::default()).expect("run").result());
    assert_eq!(result.stop_reason, Some(StopReason::Budget));
    assert_eq!(heavy.requests().len(), 0);
}
