// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `A2aError` and the failed tool results (FR-RPP12): the reference's codes and names, its messages
//! (D-1), and no value of the caller's `headers` in any text, with a planted bearer token.

mod support;

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aError, A2aOptions, connect_a2a};
use lugos_core::{BoxError, HttpRequest, HttpResponse};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    AGENT_URL, CARD_URL, Handler, RPC_URL, TckExecutor, TestTransport, call_once, handler, respond,
    respond_json, server,
};

/// A connection's answer and headers, and the code, name and message it fails with.
type Case = (Handler, Vec<(String, String)>, &'static str, &'static str, String);

const TOKEN: &str = "planted-7c1f0e9a";

fn bearer() -> Vec<(String, String)> {
    vec![("Authorization".to_owned(), format!("Bearer {TOKEN}"))]
}

fn connect(
    answer: Handler,
    headers: Vec<(String, String)>,
) -> (Arc<TestTransport>, Result<lugos_a2a::A2aConnection, A2aError>) {
    let wire = TestTransport::new(answer);
    let mut options: A2aOptions = A2aOptions::new(AGENT_URL, wire.clone());
    options.name = Some("weather".to_owned());
    options.headers = Some(Arc::new(move || headers.clone()));
    let connected = futures::executor::block_on(connect_a2a(options));
    (wire, connected)
}

fn moved() -> Handler {
    handler(|_| {
        let mut response = respond(307, "", "text/plain");
        response.headers.push(("location".to_owned(), "https://elsewhere.test/".to_owned()));
        response
    })
}

fn failing(_: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
    let error: BoxError = "connection refused".into();
    future::ready(Err(error)).boxed()
}

/// Every text an error shows, none of which may hold the token.
fn texts(error: &A2aError) -> [String; 3] {
    [error.to_string(), format!("{error:?}"), error.message().to_owned()]
}

fn card_then(rest: Handler) -> Handler {
    let card = server(support::agent_card(json!({})), &TckExecutor::new());
    Arc::new(
        move |request: HttpRequest| {
            if request.method == "GET" { card(request) } else { rest(request) }
        },
    )
}

/// FR-RPP12: given A2aError for each failure of FR-RPP10 and a headers() returning Authorization:
/// Bearer <planted token> during a 3xx, a JSON-RPC error, a transport Err and a refused header,
/// when code(), name(), Display and Debug are read, and the failed tool results, then the codes are
/// the reference's strings, the names LugosError or LugosConfigError, the messages lugos writes
/// identical to the reference's, and the planted token appears in no text
#[test]
fn codes_names_and_no_header_value() {
    let at = "http://agent.test/";
    let cases: Vec<Case> = vec![
        (
            moved(),
            bearer(),
            "a2a_unavailable",
            "LugosError",
            format!(
                "the agent card under {at} cannot be read: Error: GET {CARD_URL} was answered with a redirect (307), which lugos does not follow"
            ),
        ),
        (
            Arc::new(failing),
            bearer(),
            "a2a_unavailable",
            "LugosError",
            format!("the agent card under {at} cannot be read: connection refused"),
        ),
        (
            handler(|_| respond(404, "Not Found", "text/plain")),
            bearer(),
            "a2a_unavailable",
            "LugosError",
            format!(
                "the agent card under {at} cannot be read: Error: Failed to fetch Agent Card from {CARD_URL}: 404"
            ),
        ),
        (
            moved(),
            vec![
                ("Authorization".to_owned(), format!("Bearer {TOKEN}")),
                ("Content-Type".to_owned(), TOKEN.to_owned()),
            ],
            "config_invalid",
            "LugosConfigError",
            "headers returns Content-Type, which lugos sets itself".to_owned(),
        ),
    ];
    for (answer, headers, code, name, message) in cases {
        let (_, connected) = connect(answer, headers);
        let error = connected.err().expect("refused");
        assert_eq!((error.code(), error.name(), error.message()), (code, name, message.as_str()));
        assert_eq!(error.to_string(), format!("{code}: {message}"));
        for text in texts(&error) {
            assert!(!text.contains(TOKEN), "{text}");
        }
    }
    let config = A2aError::ConfigInvalid("x".to_owned());
    assert_eq!(format!("{config:?}"), "ConfigInvalid(\"x\")");
    assert_eq!(format!("{:?}", A2aError::Unavailable("y".to_owned())), "Unavailable(\"y\")");
    let boxed: Box<dyn std::error::Error> = Box::new(config);
    assert_eq!(boxed.to_string(), "config_invalid: x");

    // The tool call's failures: a 3xx, a JSON-RPC error, a transport Err, a refused header.
    let rpc_error = handler(|request| {
        let body: Value = serde_json::from_slice(&request.body).expect("JSON");
        respond_json(
            200,
            &json!({ "jsonrpc": "2.0", "id": body["id"], "error": { "code": -32001, "message": "Task not found" } }),
        )
    });
    let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counted = Arc::clone(&reads);
    let rotating = move || {
        let read = counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let mut headers = bearer();
        if read > 0 {
            headers.push(("A2A-Version".to_owned(), TOKEN.to_owned()));
        }
        headers
    };
    let expected = [
        format!("the remote agent weather: Error: POST {RPC_URL} was answered with a redirect (307), which lugos does not follow"),
        "the remote agent weather: TaskNotFoundError: Task not found".to_owned(),
        "the remote agent weather: connection refused".to_owned(),
        "the remote agent weather: LugosConfigError: headers returns A2A-Version, which lugos sets itself".to_owned(),
    ];
    let tools: [Handler; 4] = [
        card_then(moved()),
        card_then(rpc_error),
        card_then(Arc::new(failing)),
        card_then(moved()),
    ];
    for (index, (answer, message)) in tools.into_iter().zip(expected).enumerate() {
        let wire = TestTransport::new(answer);
        let mut options: A2aOptions = A2aOptions::new(AGENT_URL, wire.clone());
        options.name = Some("weather".to_owned());
        options.headers =
            Some(if index == 3 { Arc::new(rotating.clone()) } else { Arc::new(bearer) });
        let connection = futures::executor::block_on(connect_a2a(options)).expect("connected");
        let (_, results) = call_once(&connection.tool, "tck-complete-task");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["output"]["code"], "tool_failed");
        assert_eq!(results[0]["output"]["message"], message);
        assert!(!results[0].to_string().contains(TOKEN), "{}", results[0]);
    }
}
