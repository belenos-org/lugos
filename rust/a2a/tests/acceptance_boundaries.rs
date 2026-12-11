// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The boundaries of the connection and of a tool call (FR-RPP10; ADR 0027): the reference's errors
//! for unusable cards, origins, transports and headers, and the refusal of a redirect (D-50). The
//! reference gives its `fetch` `redirect: 'error'`, which an `HttpTransport` has no counterpart
//! for, so Rust refuses any 3xx status the transport returns, and drops its unread body.

mod support;

use futures::executor::block_on;
use futures::stream::{self, StreamExt};
use futures::{FutureExt, future};
use lugos_a2a::{A2aError, A2aOptions, connect_a2a};
use lugos_core::{AbortController, BoxError, HttpResponse, StopReason, ToolContext};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use support::{
    AGENT_URL, CARD_URL, Handler, RPC_URL, TckExecutor, TestTransport, a2a_server, agent_card,
    call_once, handler, json_rpc_interface, respond, respond_json, server,
};

fn connect(
    wire: &Arc<TestTransport>,
    configure: impl FnOnce(&mut A2aOptions),
) -> Result<lugos_a2a::A2aConnection, A2aError> {
    let mut options = A2aOptions::new(AGENT_URL, wire.clone());
    options.name = Some("weather".to_owned());
    configure(&mut options);
    block_on(connect_a2a(options))
}

fn calls(wire: &TestTransport) -> Vec<(String, String)> {
    wire.requests().into_iter().map(|request| (request.method, request.url)).collect()
}

fn unreachable() -> Handler {
    Arc::new(|_| {
        let error: BoxError =
            "error sending request for url (http://agent.test/): dns error".into();
        future::ready(Err(error)).boxed()
    })
}

/// A redirect to another origin for every request.
fn redirecting() -> Handler {
    handler(|request| {
        let mut response = respond(307, "", "text/plain");
        let target = request.url.replace(AGENT_URL, "https://elsewhere.test");
        response.headers.push(("location".to_owned(), target));
        response
    })
}

fn card_then(rest: Handler) -> Handler {
    let card = server(agent_card(json!({})), &TckExecutor::new());
    Arc::new(move |request| if request.method == "GET" { card(request) } else { rest(request) })
}

/// FR-RPP10: given a card without a JSON-RPC interface, with protocol version 2.0, with an endpoint
/// on an unlisted origin and on a listed one; an origins entry that is not an origin; an
/// unreachable agent; a 3xx to the card and to SendMessage; headers() returning Content-Type; an
/// aborted signal, when connect_a2a and a tool call run, then a2a_unavailable or config_invalid as
/// the reference; the listed origin passes; config_invalid; a2a_unavailable; a2a_unavailable, then a
/// failed tool result (D-50); config_invalid; no request sent
#[test]
fn refusals() {
    let rest = json!({ "url": format!("{AGENT_URL}/rest"), "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0" });
    let unavailable: [(&str, Handler); 4] = [
        (
            "no JSON-RPC interface",
            server(agent_card(json!({ "supportedInterfaces": [rest] })), &TckExecutor::new()),
        ),
        (
            "protocol version 2.0",
            server(
                agent_card(
                    json!({ "supportedInterfaces": [json_rpc_interface(RPC_URL, "2.0", json!({}))] }),
                ),
                &TckExecutor::new(),
            ),
        ),
        ("unreachable", unreachable()),
        ("a 307 to the card", redirecting()),
    ];
    // The reference's texts (M22 T9, judgment S6), read from the reference run on the same cards;
    // an unreachable agent's text holds the transport's own error (D-1).
    let none = "the agent card at http://agent.test/ declares no JSON-RPC interface at A2A 1.0";
    let moved = format!(
        "the agent card under http://agent.test/ cannot be read: Error: GET {CARD_URL} was answered with a redirect (307), which lugos does not follow"
    );
    let texts = [Some(none.to_owned()), Some(none.to_owned()), None, Some(moved)];
    for ((label, answer), text) in unavailable.into_iter().zip(texts) {
        let wire = TestTransport::new(answer);
        let error = connect(&wire, |_| {}).err().unwrap_or_else(|| panic!("{label} connected"));
        assert_eq!((error.code(), error.name()), ("a2a_unavailable", "LugosError"), "{label}");
        if let Some(text) = text {
            assert_eq!(error.message(), text, "{label}");
        }
        assert_eq!(calls(&wire), [("GET".to_owned(), CARD_URL.to_owned())], "{label}");
    }

    let other = agent_card(
        json!({ "supportedInterfaces": [json_rpc_interface("http://elsewhere.test/a2a", "1.0", json!({}))] }),
    );
    let elsewhere =
        TestTransport::new(a2a_server(other.clone(), TckExecutor::new(), None, AGENT_URL));
    let refused = connect(&elsewhere, |_| {}).err().expect("refused");
    assert_eq!((refused.code(), refused.name()), ("config_invalid", "LugosConfigError"));
    assert_eq!(
        refused.message(),
        "the agent card's endpoint is on http://elsewhere.test, not http://agent.test: list it in origins to allow it"
    );
    assert_eq!(elsewhere.requests().iter().map(|r| r.url.clone()).collect::<Vec<_>>(), [CARD_URL]);

    // The listed origin passes; the SendMessage goes there.
    let listed = TestTransport::new(a2a_server(other, TckExecutor::new(), None, AGENT_URL));
    let connection =
        connect(&listed, |options| options.origins = vec!["http://elsewhere.test".to_owned()])
            .expect("listed");
    let (result, _) = call_once(&connection.tool, "tck-complete-task weather");
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(listed.posts()[0].url, "http://elsewhere.test/a2a");

    // An origins entry that is not an origin: refused before any request.
    for entry in ["http://elsewhere.test/a2a", "elsewhere.test", "ftp://elsewhere.test"] {
        let quiet = TestTransport::new(unreachable());
        let error = connect(&quiet, |options| options.origins = vec![entry.to_owned()])
            .err()
            .expect("refused");
        assert_eq!(error.code(), "config_invalid", "{entry}");
        if !entry.starts_with("ftp:") {
            // An ftp: entry is D-55's; the others are the reference's texts.
            let text = format!("origins holds \"{entry}\", which is not an origin");
            assert_eq!(error.message(), text, "{entry}");
        }
        assert!(quiet.requests().is_empty(), "{entry}");
    }

    // A redirect answering SendMessage: a failed tool result, and nothing follows it.
    let wire = TestTransport::new(card_then(redirecting()));
    let connection = connect(&wire, |_| {}).expect("connected");
    let (result, results) = call_once(&connection.tool, "tck-complete-task");
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["kind"], "error");
    assert_eq!(results[0]["output"]["code"], "tool_failed");
    assert_eq!(
        results[0]["output"]["message"],
        format!(
            "the remote agent weather: Error: POST {RPC_URL} was answered with a redirect (307), which lugos does not follow"
        ),
        "D-50"
    );
    let expected =
        [("GET".to_owned(), CARD_URL.to_owned()), ("POST".to_owned(), RPC_URL.to_owned())];
    assert_eq!(calls(&wire), expected);

    // A reserved header: refused before any request.
    for name in ["Content-Type", "content-type", "A2A-Version"] {
        let quiet = TestTransport::new(card_then(unreachable()));
        let error = connect(&quiet, |options| {
            options.headers = Some(Arc::new(move || vec![(name.to_owned(), "x".to_owned())]));
        })
        .err()
        .expect("refused");
        assert_eq!(error.code(), "config_invalid", "{name}");
        assert_eq!(error.message(), format!("headers returns {name}, which lugos sets itself"));
        assert!(quiet.requests().is_empty(), "{name}");
    }

    // An aborted signal: execute fails and sends nothing.
    let sending = TestTransport::new(card_then(unreachable()));
    let tool = connect(&sending, |_| {}).expect("connected").tool;
    let controller = AbortController::new();
    controller.abort();
    let mut ctx = ToolContext::new(Arc::new(()), 1, "call-1".to_owned(), "run-1:1:0".to_owned());
    ctx.signal = controller.signal();
    let aborted = block_on(tool.execute(json!({ "message": "tck-complete-task" }), ctx)).err();
    // lugos's text: a Rust signal carries no reason to reject with (D-3).
    assert_eq!(
        aborted.map(|error| error.to_string()).as_deref(),
        Some("the A2A tool call was aborted: the run's signal fired")
    );
    assert_eq!(sending.requests().iter().map(|r| r.method.clone()).collect::<Vec<_>>(), ["GET"]);
}

/// Drops its flag's owner when the body is dropped.
struct Dropped(Arc<AtomicBool>);

impl Drop for Dropped {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

/// FR-RPP10: given a 3xx answer whose body was never read, and SendMessage answers whose JSON-RPC
/// id is true, the string "1" or 1.0 for the request 1, when a tool call runs, then the redirect's
/// body is dropped, and true and "1" are a mismatch the SDK's strict comparison refuses
/// (tool_failed) while 1.0, the number 1 in JSON, is the answer
#[test]
fn dropped_redirect_and_exact_ids() {
    let dropped = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&dropped);
    let moved: Handler = Arc::new(move |_| {
        let guard = Dropped(Arc::clone(&flag));
        let chunks = stream::once(async move {
            let _kept = &guard;
            Ok::<Vec<u8>, BoxError>(b"never read".to_vec())
        });
        let response = HttpResponse {
            status: 307,
            headers: vec![("location".to_owned(), "https://elsewhere.test".to_owned())],
            body: chunks.boxed(),
        };
        future::ready(Ok(response)).boxed()
    });
    assert!(connect(&TestTransport::new(moved), |_| {}).is_err());
    assert!(dropped.load(Ordering::SeqCst));

    let mut outputs: Vec<Value> = Vec::new();
    for id in [json!(true), json!("1"), json!(1.0)] {
        let message =
            json!({ "messageId": "m-1", "role": "ROLE_AGENT", "parts": [{ "text": "Sunny." }] });
        let reply = json!({ "jsonrpc": "2.0", "id": id, "result": { "message": message } });
        let wire = TestTransport::new(card_then(handler(move |_| respond_json(200, &reply))));
        let connection = connect(&wire, |_| {}).expect("connected");
        let (_, results) = call_once(&connection.tool, "Weather?");
        outputs.push(results[0]["output"].clone());
    }
    let mismatch = "JSON-RPC response ID mismatch for method SendMessage. Expected 1, got";
    assert_eq!(
        [outputs[0]["message"].clone(), outputs[1]["message"].clone()],
        [
            json!(format!("the remote agent weather: Error: {mismatch} true.")),
            json!(format!("the remote agent weather: Error: {mismatch} 1.")),
        ]
    );
    assert_eq!(outputs[2], json!({ "text": "Sunny." }));
}
