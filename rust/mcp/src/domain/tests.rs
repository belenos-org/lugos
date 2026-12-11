// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The copied URL reader against the reference's media URL cases (ADR 0027, section 5): read with
//! the core's media rule (`https` alone, no userinfo), each URL case of
//! `conformance/fixtures/media/parts.json` gives the fixture's verdict, except the hosts D-55
//! refuses, which the core accepts (D-54).

use super::url::serialised;

fn valid_url(url: &str, media: bool) -> bool {
    serialised(url, media).is_some()
}
use serde_json::Value;

#[test]
fn the_copied_reader_gives_the_media_url_verdicts() {
    let path =
        format!("{}/../../conformance/fixtures/media/parts.json", env!("CARGO_MANIFEST_DIR"));
    let fixture: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("readable")).expect("JSON");
    let mut read = 0;
    for case in fixture["cases"].as_array().expect("cases") {
        let parts = case["parts"].as_array().expect("parts");
        let Some(url) = parts.iter().find_map(|part| part["url"].as_str()) else { continue };
        let message = case["verdict"]["error"]["message"].as_str().unwrap_or_default();
        let expected = match message {
            "" => true,
            _ if message.ends_with("url must be an absolute https: URL") => false,
            _ if message.ends_with("url must hold no user or password") => false,
            _ => continue,
        };
        let lower = url.to_lowercase();
        if expected && (!url.is_ascii() || lower.contains("xn--") || lower.contains("%78n--")) {
            assert!(!valid_url(url, true), "{url}: D-55 refuses it");
            continue;
        }
        assert_eq!(valid_url(url, true), expected, "{url}");
        read += 1;
    }
    assert!(read > 40, "{read} cases read");
}
