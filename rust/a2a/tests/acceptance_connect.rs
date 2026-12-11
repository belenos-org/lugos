// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/acceptance/connect.test.ts
//!
//! The connection (ADR 0011, sections 6 and 7): FR-A2A2. FR-A2A1 is a usage test
//! (`usage_connect_to_a_remote_agent.rs`). Against the in-process server and hand-written wire
//! fixtures, through the recording test transport. The reference's "no fetch" and a fractional
//! `maxRounds` cannot be written in Rust: the transport is a required argument and `max_rounds` a
//! `u32`. An `HttpTransport` has no redirect mode: lugos refuses any 3xx it receives instead of
//! `redirect: 'error'` (D-50), and nothing follows the 307 below.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future;
use lugos_a2a::{A2aError, A2aOptions, connect_a2a};
use lugos_core::{BoxError, HttpResponse};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::{
    AGENT_URL, CARD_URL, Handler, Recorded, SEND_MESSAGE, TckExecutor, TestTransport, a2a_server,
    agent_card, call_once, handler, json_rpc_interface, respond, respond_json,
};

/// A change to the options.
type Configure = Box<dyn FnOnce(&mut A2aOptions)>;

fn server_of(card: Value, base: &str) -> Handler {
    a2a_server(card, TckExecutor::new(), None, base)
}

fn card_body(body: Value) -> Handler {
    handler(move |_| respond_json(200, &body))
}

fn without(field: &str) -> Value {
    let mut card = agent_card(json!({}));
    card.as_object_mut().expect("an object").remove(field);
    card
}

fn only(url: &str) -> Value {
    agent_card(json!({ "supportedInterfaces": [json_rpc_interface(url, "1.0", json!({}))] }))
}

fn connect(
    wire: &Arc<TestTransport>,
    url: &str,
    configure: impl FnOnce(&mut A2aOptions),
) -> Result<lugos_a2a::A2aConnection, A2aError> {
    let mut options = A2aOptions::new(url, wire.clone());
    options.name = Some("weather".to_owned());
    configure(&mut options);
    block_on(connect_a2a(options))
}

/// FR-A2A2: given cards whose only JSONRPC interface is on another origin (https://elsewhere.test),
/// on http instead of https for an https URL, and on another port; the first with origins:
/// [https://elsewhere.test]; cards with only an HTTP+JSON interface, with a JSONRPC interface at
/// protocol version 0.3, answered with 404 or with a redirect (307) to another origin; cards not
/// valid for lugos (ADR 0011, section 7): a JSON array, a card without name, a card without
/// supportedInterfaces, a selected interface whose url is not absolute; a fetch that rejects;
/// invalid options (url not absolute, no fetch, an origins entry that is not an origin, maxRounds:
/// 0); headers returning A2A-Version and content-type; a connected tool whose headers callback
/// returns a2a-version on its second read, when connectA2a is called, and with origins and the last
/// connection a run calls the tool, then the three cross-origin cards reject with LugosConfigError
/// naming the endpoint’s origin, and no request reaches it; with origins, the connection resolves
/// and the tool call’s SendMessage goes to the listed origin; the unusable and invalid cards, the
/// redirect and the rejecting fetch reject with LugosError code a2a_unavailable; every recorded
/// request, the card’s and every SendMessage included, has redirect: error, and no request follows
/// the redirect; the invalid options reject with LugosConfigError before any request; each reserved
/// header makes connectA2a reject with LugosConfigError naming it, and the later read ends the tool
/// call tool_failed with no SendMessage
#[test]
fn connect_refusals() {
    let mut recorded: Vec<Recorded> = Vec::new();

    // The cross-origin endpoints: refused by name, before any request reaches them.
    let cross_origin = [
        (AGENT_URL, only("https://elsewhere.test/a2a"), "https://elsewhere.test"),
        ("https://agent.test", only("http://agent.test/a2a"), "http://agent.test"),
        (AGENT_URL, only("http://agent.test:8080/a2a"), "http://agent.test:8080"),
    ];
    for (url, card, origin) in cross_origin {
        let wire = TestTransport::new(server_of(card, url));
        let refused = connect(&wire, url, |_| {}).err().expect("refused");
        assert_eq!((refused.code(), refused.name()), ("config_invalid", "LugosConfigError"));
        assert!(refused.message().contains(origin), "{refused}");
        let urls: Vec<String> = wire.requests().into_iter().map(|r| r.url).collect();
        assert_eq!(urls, [format!("{url}/.well-known/agent-card.json")]);
        recorded.extend(wire.requests());
    }

    // The listed origin: the connection resolves and the message goes there.
    let listed = TestTransport::new(server_of(only("https://elsewhere.test/a2a"), AGENT_URL));
    let allowed = connect(&listed, AGENT_URL, |options| {
        options.origins = vec!["https://elsewhere.test".to_owned()];
    })
    .expect("connected");
    let (result, results) = call_once(&allowed.tool, "tck-complete-task weather");
    assert_eq!(result.stop_reason, Some(lugos_core::StopReason::End));
    assert_eq!(results[0]["kind"], "value");
    let sent: Vec<String> = listed
        .requests()
        .into_iter()
        .filter(|r| r.rpc_method.as_deref() == Some(SEND_MESSAGE))
        .map(|r| r.url)
        .collect();
    assert_eq!(sent, ["https://elsewhere.test/a2a"]);
    recorded.extend(listed.requests());

    // Unusable and invalid cards, the redirect and a rejecting transport: a2a_unavailable.
    let rest = json!({ "url": format!("{AGENT_URL}/rest"), "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0" });
    let v03 = json_rpc_interface(&format!("{AGENT_URL}/v03"), "0.3", json!({}));
    let moved = handler(|_| {
        let mut response = respond(307, "", "text/plain");
        let location = "https://elsewhere.test/.well-known/agent-card.json".to_owned();
        response.headers.push(("location".to_owned(), location));
        response
    });
    let rejecting: Handler = Arc::new(|_| {
        let error: BoxError = "getaddrinfo ENOTFOUND agent.test".into();
        future::ready(Err::<HttpResponse, BoxError>(error)).boxed()
    });
    let unusable: Vec<(&str, Handler)> = vec![
        (
            "HTTP+JSON only",
            server_of(agent_card(json!({ "supportedInterfaces": [rest] })), AGENT_URL),
        ),
        ("JSONRPC 0.3", server_of(agent_card(json!({ "supportedInterfaces": [v03] })), AGENT_URL)),
        ("404", handler(|_| respond(404, "Not Found", "text/plain"))),
        ("307", moved),
        ("a JSON array", card_body(json!([agent_card(json!({}))]))),
        ("no name", card_body(without("name"))),
        ("no supportedInterfaces", card_body(without("supportedInterfaces"))),
        (
            "a relative url",
            card_body(agent_card(
                json!({ "supportedInterfaces": [json_rpc_interface("/a2a", "1.0", json!({}))] }),
            )),
        ),
        ("a rejecting transport", rejecting),
    ];
    // The reference's texts (M22 T9, judgment S6), read from the reference run on the same cards.
    let at = "the agent card at http://agent.test/";
    let texts: Vec<Option<String>> = vec![
        Some(format!("{at} declares no JSON-RPC interface at A2A 1.0")),
        Some(format!("{at} declares no JSON-RPC interface at A2A 1.0")),
        None,
        None,
        Some(format!("{at} is not a JSON object with a name")),
        Some(format!("{at} is not a JSON object with a name")),
        Some(format!("{at} has no supportedInterfaces")),
        Some(format!("{at} declares an interface URL that is not absolute")),
        None,
    ];
    for ((label, answer), text) in unusable.into_iter().zip(texts) {
        let wire = TestTransport::new(answer);
        let failed = connect(&wire, AGENT_URL, |_| {}).err().expect(label);
        assert_eq!((failed.code(), failed.name()), ("a2a_unavailable", "LugosError"), "{label}");
        if let Some(text) = text {
            assert_eq!(failed.message(), text, "{label}");
        }
        // Nothing follows the redirect, nor any other card.
        let sent: Vec<(String, String)> =
            wire.requests().into_iter().map(|r| (r.method, r.url)).collect();
        assert_eq!(sent, [("GET".to_owned(), CARD_URL.to_owned())], "{label}");
        recorded.extend(wire.requests());
    }

    // Invalid options: refused before any request.
    let quiet = TestTransport::new(server_of(agent_card(json!({})), AGENT_URL));
    let invalid: Vec<Configure> = vec![
        Box::new(|options| options.url = "agent.test".to_owned()),
        Box::new(|options| options.origins = vec!["https://elsewhere.test/a2a".to_owned()]),
        Box::new(|options| options.max_rounds = 0),
    ];
    let texts = [
        "the A2A agent URL agent.test is invalid",
        "origins holds \"https://elsewhere.test/a2a\", which is not an origin",
        "maxRounds must be a positive integer, not 0",
    ];
    for (configure, text) in invalid.into_iter().zip(texts) {
        let refused = connect(&quiet, AGENT_URL, configure).err().expect("refused");
        assert_eq!((refused.code(), refused.message()), ("config_invalid", text));
    }
    assert_eq!(quiet.requests().len(), 0);

    // Reserved headers: refused at connection, and at a later read during a tool call.
    for name in ["A2A-Version", "content-type"] {
        let wire = TestTransport::new(server_of(agent_card(json!({})), AGENT_URL));
        let refused = connect(&wire, AGENT_URL, |options| {
            options.headers = Some(Arc::new(move || vec![(name.to_owned(), "x".to_owned())]));
        })
        .err()
        .expect("refused");
        assert_eq!(refused.code(), "config_invalid");
        assert!(refused.message().contains(name), "{refused}");
        assert_eq!(wire.requests().len(), 0);
    }
    let reads = Arc::new(AtomicUsize::new(0));
    let later = TestTransport::new(server_of(agent_card(json!({})), AGENT_URL));
    let connection = connect(&later, AGENT_URL, |options| {
        options.headers = Some(Arc::new(move || {
            if reads.fetch_add(1, Ordering::SeqCst) == 0 {
                vec![]
            } else {
                vec![("a2a-version".to_owned(), "0.3".to_owned())]
            }
        }));
    })
    .expect("connected");
    let (_, results) = call_once(&connection.tool, "tck-complete-task weather");
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["kind"], "error");
    assert_eq!(results[0]["output"]["code"], "tool_failed");
    assert!(results[0]["output"]["message"].as_str().unwrap_or_default().contains("a2a-version"));
    let methods: Vec<String> = later.requests().into_iter().map(|r| r.method).collect();
    assert_eq!(methods, ["GET"]);
    recorded.extend(later.requests());

    // 3 cross-origin cards, the listed origin's card and message, 9 unusable cards, 1 later card.
    assert_eq!(recorded.len(), 15);
}
