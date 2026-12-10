// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port packages/core/test/unit/media-input.test.ts at M21's pin move (ADR 0026 §7).
//!
//! The syntax rules of a run input's parts and the input-token bound with media (M20, ADR 0025 §6
//! and §9). Each rule has an allowed and a refused example; a refused input fails before any
//! event. A part of type `audio` cannot be built in Rust: its JSON is refused when read.

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, Budget, ErrorCode, FilePart, ImagePart, MEDIA_TOKENS, ModelRequest, RunInput,
    StopReason, ToolOutput, UserPart, define_agent, request_byte_length, request_byte_length_with,
    tool_content,
};
use serde_json::json;
use std::sync::Arc;
use support::{ScriptedModel, settings, text, tool, tool_turn};

const PNG_DATA: &str = "iVBORw0KGgo=";

/// Runs `part` after a text part (an empty list without one): the model calls and the last
/// event, or the error `run` returns.
fn attempt(part: Option<UserPart>) -> (usize, Result<Option<AgentEvent>, lugos_core::LugosError>) {
    let model = Arc::new(ScriptedModel::new(vec![text(&["ok"])]));
    let agent = define_agent(model.clone(), Budget::new(1), settings::<()>("a")).expect("agent");
    let input: Vec<UserPart> = part.into_iter().fold(Vec::new(), |mut parts, part| {
        parts.extend([UserPart::Text { text: "Look:".to_owned() }, part]);
        parts
    });
    let outcome = agent
        .run(input, Default::default())
        .map(|handle| block_on(handle.collect::<Vec<_>>()).last().cloned());
    (model.sent().len(), outcome)
}

/// Expects every allowed part to run, and every refused part to fail naming part 1 and its rule.
fn rule(allowed: Vec<UserPart>, refused: Vec<UserPart>, message: &str) {
    for part in allowed {
        let (calls, outcome) = attempt(Some(part.clone()));
        assert_eq!(calls, 1, "{part:?}");
        let last = outcome.expect("a run");
        assert!(
            matches!(last, Some(AgentEvent::RunFinished { stop_reason: StopReason::End, .. })),
            "{part:?}"
        );
    }
    for part in refused {
        let (calls, outcome) = attempt(Some(part.clone()));
        let Err(error) = outcome else { panic!("{part:?} was accepted") };
        assert_eq!(error.code, ErrorCode::ConfigInvalid, "{part:?}");
        assert!(error.message.contains(&format!("run input part 1: {message}")), "{part:?}");
        assert_eq!(calls, 0, "{part:?}");
    }
}

fn image(media_type: &str) -> UserPart {
    let data = Some(PNG_DATA.to_owned());
    UserPart::Image(ImagePart { media_type: media_type.to_owned(), data, url: None })
}

fn file(media_type: &str) -> UserPart {
    let (media_type, data) = (media_type.to_owned(), Some(PNG_DATA.to_owned()));
    UserPart::File(FilePart { media_type, filename: None, data, url: None })
}

fn data(value: &str) -> UserPart {
    let data = Some(value.to_owned());
    UserPart::Image(ImagePart { media_type: "image/png".to_owned(), data, url: None })
}

fn url(value: &str) -> UserPart {
    let url = Some(value.to_owned());
    UserPart::Image(ImagePart { media_type: "image/png".to_owned(), data: None, url })
}

/// FR-MED2: given the four image types as image and application/pdf as file, then image/svg+xml,
/// image/bmp, application/pdf as image, image/png as file, text/plain as file and an empty media
/// type, when agent.run(parts) is called, then the allowed parts run, and each refused one throws
/// LugosConfigError naming the part index and the rule, with no event and no model call
#[test]
fn media_types() {
    let mut allowed: Vec<UserPart> =
        ["image/png", "image/jpeg", "image/gif", "image/webp"].map(image).into();
    allowed.push(file("application/pdf"));
    rule(
        allowed,
        ["image/svg+xml", "image/bmp", "application/pdf", ""].map(image).into(),
        "an image's mediaType must be image/png, image/jpeg, image/gif or image/webp, not ",
    );
    rule(
        Vec::new(),
        ["image/png", "text/plain", ""].map(file).into(),
        "a file's mediaType must be application/pdf, not ",
    );
    let audio = json!({ "type": "audio", "mediaType": "audio/wav", "data": PNG_DATA });
    assert!(serde_json::from_value::<UserPart>(audio).is_err());
}

/// FR-MED3: given data iVBORw0KGgo= and AAAA, then an empty string, a newline inside, a
/// data:image/png;base64, prefix, the URL-safe -_ and AAA without padding, when agent.run(parts)
/// is called, then the first two run and each other one throws LugosConfigError naming the part
/// index and the rule, with no event and no model call
#[test]
fn base64_data() {
    rule(
        vec![data("iVBORw0KGgo="), data("AAAA")],
        vec![
            data(""),
            data("iVBO\nRw0KGgo="),
            data(&format!("data:image/png;base64,{PNG_DATA}")),
            data("ab-_"),
            data("AAA"),
        ],
        "data must be padded base64 (RFC 4648 §4) with no whitespace and no data: prefix",
    );
}

/// FR-MED4: given https://example.test/a.png?sig=x, then http:, data:, file: and relative URLs, a
/// URL with userinfo, both data and url, neither, an empty list and an empty filename, when
/// agent.run(parts) is called, then the first runs and each other one throws LugosConfigError
/// naming the part index and the rule, with no event and no model call
#[test]
fn urls_sources_and_filenames() {
    rule(
        vec![url("https://example.test/a.png?sig=x")],
        vec![
            url("http://example.test/a.png"),
            url("data:image/png;base64,AAAA"),
            url("file:///a.png"),
            url("/a.png"),
        ],
        "url must be an absolute https: URL",
    );
    rule(
        Vec::new(),
        vec![url("https://u:p@example.test/a.png"), url("https://u@example.test/a.png")],
        "url must hold no user or password",
    );
    let both = ImagePart {
        media_type: "image/png".to_owned(),
        data: Some(PNG_DATA.to_owned()),
        url: Some("https://example.test/a.png".to_owned()),
    };
    rule(
        Vec::new(),
        vec![UserPart::Image(both)],
        "a part holds exactly one of data and url, not both",
    );
    let neither = FilePart {
        media_type: "application/pdf".to_owned(),
        filename: None,
        data: None,
        url: None,
    };
    rule(
        Vec::new(),
        vec![UserPart::File(neither)],
        "a part holds exactly one of data and url, not neither",
    );
    let named = |filename: &str| {
        let (media_type, data) = ("application/pdf".to_owned(), Some(PNG_DATA.to_owned()));
        UserPart::File(FilePart {
            media_type,
            filename: Some(filename.to_owned()),
            data,
            url: None,
        })
    };
    rule(vec![named("report.pdf")], vec![named("")], "filename must not be empty");
    let (calls, outcome) = attempt(None);
    let Err(empty) = outcome else { panic!("the empty list was accepted") };
    assert_eq!(empty.code, ErrorCode::ConfigInvalid);
    assert!(empty.message.contains("run input: a list of parts must not be empty"));
    assert_eq!(calls, 0);
}

/// The requests and last event of a two-step run whose tool returns `output`.
fn two_steps(
    input: RunInput,
    output: ToolOutput,
    max_input_tokens: u64,
    media_tokens: Option<u64>,
) -> (Vec<ModelRequest>, Option<AgentEvent>) {
    let turns = vec![tool_turn(&[("c1", "look", "{}")]), text(&["A chart."])];
    let model = Arc::new(ScriptedModel::new(turns));
    let look = tool("look", move |_, _| futures::future::ready(Ok(output.clone())).boxed());
    let mut options = settings::<()>("a");
    options.tools = vec![look.arc()];
    let mut budget = Budget::new(2);
    budget.max_input_tokens = Some(max_input_tokens);
    budget.media_tokens = media_tokens;
    let agent = define_agent(model.clone(), budget, options).expect("agent");
    let events: Vec<AgentEvent> =
        block_on(agent.run(input, Default::default()).expect("a run").collect());
    (model.sent(), events.last().cloned())
}

fn finished(stop_reason: StopReason, output: Option<&str>) -> Option<AgentEvent> {
    Some(AgentEvent::RunFinished { stop_reason, output: output.map(|output| json!(output)) })
}

/// FR-MED18: given maxInputTokens 5,000, one inline 1 MB PNG and the default mediaTokens, then the
/// same with mediaTokens 6,000, when agent.run runs two steps, then the first makes both model
/// calls, its bound counting the image as mediaTokens plus its text bytes each step, and the
/// second stops with budget before the first model call
#[test]
fn an_inline_image_in_the_input_counts_media_tokens() {
    assert_eq!(MEDIA_TOKENS, 2000);
    // 1,048,578 bytes once decoded; lugos never decodes them.
    let payload = "AAAA".repeat(349_526);
    let input = RunInput::from(vec![
        UserPart::Text { text: "What is this?".to_owned() },
        UserPart::Image(ImagePart {
            media_type: "image/png".to_owned(),
            data: Some(payload.clone()),
            url: None,
        }),
    ]);
    let seen = || ToolOutput::Value(json!("seen"));
    let (requests, last) = two_steps(input.clone(), seen(), 5000, None);
    assert_eq!(requests.len(), 2);
    assert_eq!(last, finished(StopReason::End, Some("A chart.")));
    // The bound: the request's JSON bytes with the payload left out, plus MEDIA_TOKENS per part.
    let bound = |request: &ModelRequest| {
        let mut sent = request.clone();
        sent.max_output_tokens = None;
        let mut text = serde_json::to_string(&sent).expect("JSON");
        text = text.replace(&format!(",\"data\":\"{payload}\""), "");
        text.replace(&format!("\"data\":\"{payload}\","), "").len() as u64 + MEDIA_TOKENS
    };
    for request in &requests {
        let mut sent = request.clone();
        sent.max_output_tokens = None;
        assert_eq!(request_byte_length(&sent), bound(request));
        assert_eq!(request_byte_length_with(&sent, 10), bound(request) - MEDIA_TOKENS + 10);
    }
    // The core's count each step is that bound: exactly the tokens left passes, one fewer stops.
    let (first, second) = (bound(&requests[0]), bound(&requests[1]));
    let exact = 10 + second;
    assert_eq!(two_steps(input.clone(), seen(), exact, None).0.len(), 2);
    let (short, last) = two_steps(input.clone(), seen(), exact - 1, None);
    assert_eq!(short.len(), 1);
    assert_eq!(last, finished(StopReason::Budget, None));
    assert!(first < 5000);

    let (refused, last) = two_steps(input, seen(), 5000, Some(6000));
    assert_eq!(refused.len(), 0);
    assert_eq!(last, finished(StopReason::Budget, None));
}

/// FR-MED18: given maxInputTokens 5,000, mediaTokens 300 and a tool returning tool content with an
/// inline 1 MB PNG, when agent.run runs two steps, then the second model call is made, the core
/// counting the image as mediaTokens, not its base64 bytes, so its bound is
/// requestByteLength(request, { mediaTokens: 300 }): exactly the tokens left passes, one fewer
/// stops
#[test]
fn an_inline_image_in_tool_content_counts_media_tokens() {
    // 1,048,578 bytes once decoded, 1,398,104 in base64: far above the budget.
    let payload = "AAAA".repeat(349_526);
    let image = UserPart::Image(ImagePart {
        media_type: "image/png".to_owned(),
        data: Some(payload.clone()),
        url: None,
    });
    let chart = || tool_content(vec![image.clone()], json!({ "bars": 3 }));
    let input = RunInput::from("Draw it.");
    let (requests, last) = two_steps(input.clone(), chart(), 5000, Some(300));
    assert_eq!(requests.len(), 2);
    assert_eq!(last, finished(StopReason::End, Some("A chart.")));
    let mut second = requests[1].clone();
    assert!(serde_json::to_string(&second.messages).expect("JSON").contains(&payload));
    second.max_output_tokens = None;
    let bound = request_byte_length_with(&second, 300);
    assert!(bound < 5000 - 10);
    // The first model call reported 10 input tokens; the second's bound is the core's count.
    assert_eq!(two_steps(input.clone(), chart(), 10 + bound, Some(300)).0.len(), 2);
    let (short, last) = two_steps(input, chart(), 10 + bound - 1, Some(300));
    assert_eq!(short.len(), 1);
    assert_eq!(last, finished(StopReason::Budget, None));
}
