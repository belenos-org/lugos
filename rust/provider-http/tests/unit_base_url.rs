// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The hand-written base-URL joining: the reference's `baseURLOf` and `post` give
//! `baseURL + path + query`, the base URL without its query and trailing slashes.

use lugos_core::ErrorCode;
use lugos_provider_http::internal::BaseUrl;

fn joined(base: &str, path: &str) -> String {
    BaseUrl::parse(base).expect("a valid base URL").join(path)
}

/// FR-LANG45: given base URLs with and without a trailing slash and with a query, when an
/// endpoint's path is joined, then the path follows the root and the query survives the join
#[test]
fn joins_keep_the_query() {
    let path = "/chat/completions";
    let url = "https://api.example.invalid/v1/chat/completions";
    assert_eq!(joined("https://api.example.invalid/v1", path), url);
    assert_eq!(joined("https://api.example.invalid/v1/", path), url);
    assert_eq!(joined("https://api.example.invalid/v1//", path), url);
    assert_eq!(
        joined("https://api.example.invalid/v1/?api-version=2026-01-01&x=1", path),
        format!("{url}?api-version=2026-01-01&x=1")
    );
    assert_eq!(joined("https://api.example.invalid/v1?a=1", path), format!("{url}?a=1"));
    assert_eq!(joined("http://localhost:8080", "/embeddings"), "http://localhost:8080/embeddings");
}

/// A base URL that is not absolute, or that has a fragment, is refused with the reference's
/// configuration errors
#[test]
fn invalid_base_urls() {
    for text in ["", "/v1", "api.example.invalid/v1", "https://", "1http://h", "https://user@/v1"] {
        let error = BaseUrl::parse(text).expect_err(text);
        assert_eq!(error.code, ErrorCode::ConfigInvalid, "{text}");
        assert_eq!(error.message, "httpProvider: baseURL must be an absolute URL", "{text}");
    }
    let error = BaseUrl::parse("https://api.example.invalid/v1#part").expect_err("a fragment");
    assert_eq!(error.message, "httpProvider: baseURL must not have a fragment");
}
