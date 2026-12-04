// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-LANG22: the reference's cassettes, replayed in place through `lugos_testing`'s replaying
//! transport behind the chat model; a body with one changed field matches no cassette.

mod support;

use lugos_core::{ModelRequest, ModelStreamPart};
use lugos_provider_http::ModelOptions;
use serde_json::json;
use std::sync::Arc;
use support::{BASE_URL, Replay, parts, provider_error, provider_with};

const MODEL_ID: &str = "mistral-small-3.2-24b-instruct-2506";
const FOLDER: &str = "chat-text-final-usage";

/// The request the cassette recorded, with the user's text `text`.
fn request(text: &str) -> ModelRequest {
    let mut request = ModelRequest::default();
    request.messages = serde_json::from_value(json!([
        { "role": "system", "content": "You are terse." },
        { "role": "user", "content": [{ "type": "text", "text": text }] }
    ]))
    .expect("messages");
    request
}

/// FR-LANG22: given the cassette folders of FR-LANG10, when the ported Rust tests replay them in
/// place through lugos_testing's replaying transport and a body with one changed field is sent,
/// then the replay passes as in the reference and the changed body fails with an error naming the
/// cassette folder, the method and the URL
#[test]
fn replayed_in_place_and_a_changed_body_refused() {
    let replay = Replay::new(FOLDER);
    let chat = provider_with(Arc::new(replay.clone()), |config| config.max_retries = 0)
        .chat(MODEL_ID, ModelOptions::default())
        .expect("a model");
    let replayed = parts(chat.as_ref(), request("Say hello."));
    assert!(matches!(replayed.last(), Some(ModelStreamPart::Finish { .. })), "{replayed:?}");

    let changed = parts(chat.as_ref(), request("Say goodbye."));
    assert_eq!(changed.len(), 1);
    let error = provider_error(&changed[0]);
    assert_eq!(error.status, 0);
    let url = format!("{BASE_URL}/chat/completions");
    assert!(error.message.starts_with("recordReplay: no cassette in "), "{}", error.message);
    assert!(error.message.contains(FOLDER), "{}", error.message);
    assert!(error.message.ends_with(&format!(" matches POST {url}")), "{}", error.message);
}
