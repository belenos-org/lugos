// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The URL reader against the reference's verdicts (ADR 0027, section 5; FR-RPP5).
//! `conformance/fixtures/urls/urls.json` holds what the reference does with each string as the
//! agent URL, as an `origins` entry, as the card's endpoint, and as an endpoint whose origin is
//! listed; `rust` is the verdict this crate must give, the reference's except for D-55's two
//! classes. The cases of `media/parts.json` replay the reader itself, compiled in from the crate's
//! source, with the scheme limited to `https` and userinfo refused, as the core reads a part's URL.

mod support;

#[allow(dead_code)]
#[path = "../src/domain/url.rs"]
mod url;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{BoxError, HttpRequest, HttpResponse, HttpTransport};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{Arc, Mutex};
use support::{AGENT_URL, agent_card, card_url, json_rpc_interface, respond_json};

fn fixture(path: &str) -> Value {
    let at = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/fixtures").join(path);
    serde_json::from_str(&std::fs::read_to_string(at).expect("the fixture")).expect("JSON")
}

/// The fixture's transport: it records each request's URL, serves `card` at the agent's card URL
/// when there is one, and refuses every other request, so that nothing leaves the process.
struct Fixture {
    card: Option<Value>,
    sent: Mutex<Vec<String>>,
}

impl HttpTransport for Fixture {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.sent.lock().expect("unpoisoned").push(request.url.clone());
        match &self.card {
            Some(card) if request.method == "GET" && request.url == card_url(AGENT_URL) => {
                future::ready(Ok(respond_json(200, card))).boxed()
            }
            _ => {
                let refused: BoxError = "TypeError: the URL fixture sends nothing".into();
                future::ready(Err(refused)).boxed()
            }
        }
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// What a role gave: the URLs sent, and the error if any, in the fixture's form.
fn outcome(url: &str, card: Option<Value>, origins: Vec<String>) -> (Value, Value) {
    let transport = Arc::new(Fixture { card, sent: Mutex::default() });
    let mut options: A2aOptions = A2aOptions::new(url, transport.clone());
    options.name = Some("weather".to_owned());
    options.origins = origins;
    let connected = block_on(connect_a2a(options));
    let sent = json!(transport.sent.lock().expect("unpoisoned").clone());
    let error = match connected {
        Ok(_) => Value::Null,
        Err(error) => {
            json!({ "name": error.name(), "code": error.code(), "message": error.message() })
        }
    };
    (sent, error)
}

/// The verdict of a role: `accepted` when the request reached the transport (`reached`) or the
/// connection succeeded, else `refused` with the code.
fn verdict(sent: &Value, error: &Value, reached: bool) -> Value {
    let accepted = if reached {
        !sent.as_array().is_none_or(Vec::is_empty) && error["code"] != "config_invalid"
    } else {
        error.is_null()
    };
    if accepted { json!({ "accepted": true }) } else { json!({ "refused": error["code"] }) }
}

fn endpoint_card(endpoint: &str) -> Value {
    agent_card(json!({ "supportedInterfaces": [json_rpc_interface(endpoint, "1.0", json!({}))] }))
}

/// FR-RPP5: given conformance/fixtures/urls/urls.json, written by the reference (URL.canParse,
/// origins, isOrigin and checkOrigin outcomes), when each string is the agent URL, an origins
/// entry, the card's endpoint, and an endpoint on a listed origin, then lugos-a2a gives each
/// origin and outcome as the reference; the only exceptions are D-55's two classes, refused with
/// config_invalid before any request (an endpoint on one refused as an unlisted origin)
#[test]
fn urls_as_the_reference() {
    let cases = fixture("urls/urls.json")["cases"].as_array().cloned().unwrap_or_default();
    assert_eq!(cases.len(), 77);
    for case in cases {
        let (name, url) =
            (case["name"].as_str().unwrap_or_default(), case["url"].as_str().unwrap_or_default());
        let d55 = case["d55"].as_array().is_some_and(|classes| !classes.is_empty());
        let origin = case["parse"]["origin"].as_str().map(str::to_owned);
        let roles: [(&str, (Value, Value), bool); 4] = [
            ("agent", outcome(url, None, vec![]), true),
            ("origins", outcome(AGENT_URL, None, vec![url.to_owned()]), true),
            ("endpoint", outcome(AGENT_URL, Some(endpoint_card(url)), vec![]), false),
            (
                "listed",
                outcome(AGENT_URL, Some(endpoint_card(url)), origin.clone().into_iter().collect()),
                false,
            ),
        ];
        for (role, (sent, error), reached) in roles {
            let expected = &case["a2a"][role];
            if expected.is_null() {
                assert!(origin.is_none(), "{name} {role}");
                continue;
            }
            assert_eq!(verdict(&sent, &error, reached), expected["rust"], "{name} {role}: {error}");
            if d55 {
                if role == "agent" || role == "origins" {
                    assert_eq!(sent, json!([]), "{name} {role}: D-55 refuses before any request");
                }
                continue;
            }
            assert_eq!(sent, expected["reference"]["sent"], "{name} {role}");
            let reference = expected["reference"].get("error").cloned().unwrap_or(Value::Null);
            assert_eq!(error, reference, "{name} {role}");
        }
    }
}

/// FR-RPP5: given the URL cases of conformance/fixtures/media/parts.json, when the crate's reader
/// reads each with the scheme limited to https and userinfo refused, then it gives the fixture's
/// verdict, except a host with an xn-- label, which D-55 refuses
#[test]
fn parts_urls_as_the_core() {
    let cases = fixture("media/parts.json")["cases"].as_array().cloned().unwrap_or_default();
    let mut read = 0;
    for case in cases {
        let name = case["name"].as_str().unwrap_or_default();
        let Some(given) = name.strip_prefix("url ") else { continue };
        read += 1;
        let accepted = match url::read(given) {
            Ok(parsed) => {
                parsed.origin().starts_with("https://")
                    && parsed.href().starts_with(parsed.origin())
            }
            Err(_) => false,
        };
        let host =
            given.split("//").nth(1).unwrap_or_default().split('/').next().unwrap_or_default();
        let punycode = host.split('.').any(|label| label.to_ascii_lowercase().starts_with("xn--"));
        let expected = case["verdict"]["accepted"] == true && !punycode;
        assert_eq!(accepted, expected, "{name}");
    }
    assert!(read > 30, "{read} URL cases");
}
