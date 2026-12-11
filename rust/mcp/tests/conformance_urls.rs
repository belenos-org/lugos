// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-RPP5: the URLs `connect_mcp` accepts and refuses, judged by the reference
//! (`conformance/fixtures/urls/urls.json`, the `mcp` role, written from `connectMcp({ url })`).
//! An accepted URL reaches the caller's transport, which this test's refuses, so the connection
//! fails `mcp_unavailable`; a refused one is `config_invalid` before any request. The expected
//! verdict is the fixture's `rust` field, which differs from the reference's only by D-55's two
//! classes: a host that is not ASCII or has an `xn--` label after percent-decoding, and a scheme
//! other than `http` and `https`.

use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use lugos_mcp::{McpOptions, connect_mcp};
use serde_json::Value;
use std::sync::{Arc, Mutex};

/// A transport that records each URL and refuses every request.
#[derive(Default)]
struct Refusing(Mutex<Vec<String>>);

impl HttpTransport for Refusing {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.0.lock().expect("unpoisoned").push(request.url);
        future::ready(Err::<HttpResponse, BoxError>("the URL fixture sends nothing".into())).boxed()
    }

    fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// FR-RPP5: given conformance/fixtures/urls/urls.json, written by the reference, when lugos-mcp
/// reads each case's URL, then it accepts and refuses each URL as the reference, the only
/// exceptions D-55's two classes, refused with config_invalid before any request: a host that is
/// not ASCII or has an xn-- label in any case after percent-decoding, and a scheme other than http
/// or https
#[test]
fn fr_rpp5_the_reference_url_cases() {
    let path = format!("{}/../../conformance/fixtures/urls/urls.json", env!("CARGO_MANIFEST_DIR"));
    let fixture: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("readable")).expect("JSON");
    let cases = fixture["cases"].as_array().expect("cases");
    assert_eq!(cases.len(), 77);
    let mut wrong = Vec::new();
    for case in cases {
        let url = case["url"].as_str().expect("a URL");
        let expected = &case["mcp"]["rust"];
        let transport = Arc::new(Refusing::default());
        let error = block_on(connect_mcp(McpOptions::<()>::new(url, transport.clone()))).err();
        let sent = transport.0.lock().expect("unpoisoned").clone();
        let verdict = match error.as_ref().map(lugos_mcp::McpError::code) {
            Some("mcp_unavailable") if sent.len() == 1 => serde_json::json!({ "accepted": true }),
            Some("config_invalid") if sent.is_empty() => {
                serde_json::json!({ "refused": "config_invalid" })
            }
            other => serde_json::json!({ "code": other, "sent": sent }),
        };
        if &verdict != expected {
            wrong.push(format!("{}: {url:?} gives {verdict}, not {expected}", case["name"]));
        }
        if verdict["accepted"] == true {
            // What the reference sent and threw, amended in M22 T9 (judgment S3 and S4): the URL
            // as WHATWG serialises it, and the SDK's text for a failed discovery probe.
            let reference = &case["mcp"]["reference"];
            if serde_json::json!(sent) != reference["sent"] {
                wrong.push(format!("{}: sent {sent:?}, not {}", case["name"], reference["sent"]));
            }
            let message = error.as_ref().map(|error| error.message().to_owned());
            if message.as_deref() != reference["error"]["message"].as_str() {
                wrong.push(format!("{}: {message:?}", case["name"]));
            }
        }
        if verdict["refused"] == "config_invalid" {
            let message = error.map(|error| error.message().to_owned()).unwrap_or_default();
            assert_eq!(message, format!("the MCP server URL {url} is invalid"));
        }
    }
    assert_eq!(wrong, Vec::<String>::new());
}
