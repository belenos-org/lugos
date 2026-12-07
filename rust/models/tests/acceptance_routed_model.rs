// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/acceptance/routed-model.test.ts
//!
//! FR-RES15: routed_model hands each model call to the port the caller's `choose` returns, under
//! the caller's id. A Rust request has no signal (D-3), and a stream cannot reject: a failing
//! `choose` gives one `error` part.

mod support;

use lugos_core::{BoxError, ModelPort, ModelRequest, ModelStreamPart, ToolSpec};
use lugos_models::routed_model;
use lugos_testing::fake_model;
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{collect, parts, request};

/// FR-RES15: given routedModel(choose, { id: router:default }) with a choose that picks by
/// request.tools.length, when two model calls stream, then choose receives each request, signal
/// included, the chosen port’s parts are yielded unchanged, and id is router:default
#[test]
fn choose_picks_the_port_of_each_model_call() {
    let small_reply = parts(json!([
        { "type": "text-delta", "delta": "small" },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]));
    let large_reply = parts(json!([
        { "type": "tool-call", "callId": "c1", "name": "lookup", "input": "{}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]));
    let small = Arc::new(fake_model(vec![small_reply.clone()]).with_id("small:model"));
    let large = Arc::new(fake_model(vec![large_reply.clone()]).with_id("large:model"));
    let seen = Arc::new(Mutex::new(Vec::<ModelRequest>::new()));
    let (by_size, recorded) = ((small.clone(), large.clone()), seen.clone());
    let router = routed_model(
        move |request: &ModelRequest| -> Result<Arc<dyn ModelPort>, BoxError> {
            recorded.lock().expect("unpoisoned").push(request.clone());
            Ok(if request.tools.is_empty() { by_size.0.clone() } else { by_size.1.clone() })
        },
        "router:default",
    );
    assert_eq!(router.id(), "router:default");

    let first = request("Hi");
    let mut second = request("Hi");
    second.tools = vec![ToolSpec {
        name: "lookup".to_owned(),
        description: "Look up an order.".to_owned(),
        input_schema: json!({ "type": "object" }).as_object().cloned().expect("an object"),
    }];
    let first_parts = collect(&router, first.clone());
    let second_parts = collect(&router, second.clone());

    assert_eq!(*seen.lock().expect("unpoisoned"), [first.clone(), second.clone()]);
    assert_eq!(first_parts, small_reply);
    assert_eq!(second_parts, large_reply);
    assert_eq!(small.requests(), [first]);
    assert_eq!(large.requests(), [second]);
}

/// FR-RES15: given a choose that throws, when a model call streams, then the stream rejects with
/// its error and no port is called
#[test]
fn a_failing_choose_calls_no_port() {
    let port = Arc::new(fake_model(vec![parts(json!([
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))]));
    let router = routed_model(
        |_: &ModelRequest| -> Result<Arc<dyn ModelPort>, BoxError> { Err("no route".into()) },
        "router:default",
    );
    let streamed: Vec<ModelStreamPart> = collect(&router, request("Hi"));
    // The stream's failure is one error part, which no provider received.
    assert_eq!(
        streamed,
        parts(json!([{
            "type": "error",
            "error": { "name": "Error", "message": "no route" },
            "requestSent": false,
        }]))
    );
    assert_eq!(port.requests(), []);
}
