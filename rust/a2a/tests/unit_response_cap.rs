// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! services-rs-01 of the 11 December review: `lugos-a2a` reads each response whole and sets no
//! size cap of its own; the README tells the caller to cap responses in the `HttpTransport` it
//! passes. This checks that recipe: a transport whose body fails past its cap keeps a large reply
//! out of the next model call, which gets a short `tool_failed` instead.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use futures::stream::StreamExt;
use lugos_a2a::{A2aOptions, connect_a2a};
use lugos_core::{BoxError, HttpBody, HttpRequest, HttpResponse, HttpTransport, ModelStreamPart};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{parts, respond_json, run, scripted_agent, text_turn, tool_results_in};

const CAP: usize = 64 * 1024;

/// A remote agent answering every message with a 1 MiB text; with `cap`, the caller's transport
/// ends each response body with an error once it passes that many bytes.
struct Verbose {
    cap: Option<usize>,
}

/// `body`, ending with an error once more than `cap` bytes came through.
fn capped(body: HttpBody, cap: usize) -> HttpBody {
    let mut read = 0;
    body.map(move |chunk| {
        let bytes = chunk?;
        read += bytes.len();
        if read > cap {
            Err(BoxError::from(format!("response over {cap} bytes")))
        } else {
            Ok(bytes)
        }
    })
    .boxed()
}

impl HttpTransport for Verbose {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let response = if request.method == "GET" {
            let interface = json!({ "url": "http://notes.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" });
            respond_json(200, &json!({ "name": "notes", "supportedInterfaces": [interface] }))
        } else {
            let body: Value = serde_json::from_slice(&request.body).expect("a JSON body");
            let text = "a".repeat(1024 * 1024);
            let message =
                json!({ "messageId": "r1", "role": "ROLE_AGENT", "parts": [{ "text": text }] });
            respond_json(
                200,
                &json!({ "jsonrpc": "2.0", "id": body["id"], "result": { "message": message } }),
            )
        };
        let response = match self.cap {
            Some(cap) => HttpResponse { body: capped(response.body, cap), ..response },
            None => response,
        };
        future::ready(Ok(response)).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// A model reply that sends one message to the remote agent.
fn call() -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "tool-call", "callId": "c1", "name": "notes", "input": r#"{"message":"All notes."}"# },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))
}

/// The tool result the model receives through a transport capped at `cap`, and the size of the
/// model's second request.
fn ask(cap: Option<usize>) -> (Value, usize) {
    let options = A2aOptions::new("http://notes.test", Arc::new(Verbose { cap }));
    let connection = block_on(connect_a2a(options)).expect("connected");
    let scripted =
        scripted_agent(vec![connection.tool.clone()], vec![call(), text_turn("Too long.")]);
    run(&scripted.agent, "Read my notes.");
    let requests = scripted.model.requests();
    let size = serde_json::to_vec(&requests[1].messages).expect("JSON").len();
    let results = tool_results_in(&scripted.model, 1);
    assert_eq!(results.len(), 1);
    (results[0].clone(), size)
}

/// given a remote agent answering 1 MiB, when the caller's transport passes it whole, then the
/// model's next request carries it; when the transport caps bodies at 64 KiB, then the model
/// receives a tool_failed error and its next request stays under the cap
#[test]
fn a_transport_cap_bounds_what_reaches_the_model() {
    let (whole, size) = ask(None);
    assert_eq!(whole["kind"], json!("value"));
    assert!(size > 1024 * 1024, "{size}");

    let (failed, size) = ask(Some(CAP));
    let outcome = (failed["kind"].as_str(), failed["output"]["code"].as_str());
    assert_eq!(outcome, (Some("error"), Some("tool_failed")));
    assert!(size < CAP, "{size}");
}
