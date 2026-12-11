// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Credentials kept out of `Debug` output (promise-rs-02): the deprecated request's `Debug` redacts
//! secret header values. The cassette URLs are in usage_keep_credentials_out_of_cassette_urls.rs.

/// Given a request of the deprecated `lugos_testing::HttpRequest` holding a planted key in its
/// authorization and api-key headers, when it is formatted with `Debug`, then neither value is
/// printed (`lugos_core::HttpRequest`'s own test is in `lugos-core`).
#[test]
#[allow(deprecated)]
fn a_request_debug_redacts_secret_header_values() {
    let planted = "sk-PLANTED0123456789abcdef";
    let request = lugos_testing::HttpRequest::new("POST", "https://api.example.invalid/v1/chat")
        .with_header("authorization", &format!("Bearer {planted}"))
        .with_header("API-Key", "PLANTED-short")
        .with_header("content-type", "application/json");

    let printed = format!("{request:?}");
    assert!(!printed.contains("PLANTED"), "{printed}");
    assert!(printed.contains(r#"("authorization", "[REDACTED]")"#), "{printed}");
    assert!(printed.contains(r#"("content-type", "application/json")"#), "{printed}");
    assert!(!format!("{request:#?}").contains("PLANTED"));
}
