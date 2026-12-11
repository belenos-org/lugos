// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The media rule's URL reading against the reference's `URL.canParse`, on the `https:` cases of
//! `conformance/fixtures/urls/urls.json` (M22 T9, judgment S2): `https://[::1]443/a.png`, digits
//! after the bracket without the port's colon, is no URL for the reference, and the rule refuses
//! it too. `media/parts.json` does not gain the case, since the Python port's test counts its
//! cases and M22 changes no Python file. The cases D-54 and D-55 leave to other rules (a host
//! that is not ASCII or holds `xn--`) and those with a userinfo, which the media rule refuses
//! whatever their parse, are not read.

mod support;

use lugos_core::{Budget, ImagePart, UserPart, define_agent};
use serde_json::Value;
use std::sync::Arc;
use support::{ScriptedModel, settings, text};

/// Whether a run accepts an image part at `url` as its input.
fn accepted(url: &str) -> bool {
    let model = Arc::new(ScriptedModel::new(vec![text(&["ok"])]));
    let agent = define_agent(model, Budget::new(1), settings::<()>("a")).expect("agent");
    let image = ImagePart { media_type: "image/png".to_owned(), data: None, url: Some(url.into()) };
    let parts = vec![UserPart::Text { text: "Look.".into() }, UserPart::Image(image)];
    agent.run(parts, Default::default()).is_ok()
}

/// FR-PMD3: given the https cases of conformance/fixtures/urls/urls.json without a userinfo or a
/// host D-54 or D-55 reads otherwise, when each is an image part's url in a run's input, then the
/// run accepts it exactly when the reference's URL.canParse does, https://[::1]443/a.png refused
#[test]
fn https_urls_as_the_reference_parses_them() {
    let path = format!("{}/../../conformance/fixtures/urls/urls.json", env!("CARGO_MANIFEST_DIR"));
    let fixture: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("readable")).expect("JSON");
    let mut wrong = Vec::new();
    let mut read = 0;
    for case in fixture["cases"].as_array().expect("cases") {
        let url = case["url"].as_str().expect("a URL");
        let d55 = case["d55"].as_array().is_some_and(|classes| !classes.is_empty());
        if !url.to_ascii_lowercase().starts_with("https:") || d55 || url.contains('@') {
            continue;
        }
        read += 1;
        let expected = case["parse"]["canParse"] == true;
        if accepted(url) != expected {
            wrong.push(format!("{url:?}: accepted {}, canParse {expected}", !expected));
        }
    }
    assert_eq!(wrong, Vec::<String>::new());
    assert!(read > 20, "{read} cases read");
    assert!(!accepted("https://[::1]443/a.png"));
}
