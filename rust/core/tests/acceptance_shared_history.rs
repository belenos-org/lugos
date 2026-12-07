// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The history a run shares with its requests and step contexts (M16, ADR 0020 §8): what a model
//! or a middleware keeps stays as it was at its step, however the run grows after it.

mod support;

use futures::executor::block_on;
use futures::{FutureExt, future};
use lugos_core::{
    Budget, Decision, History, Middleware, ModelRequest, PreparedRequest, RunOptions, StepContext,
    StopReason, define_agent,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, returning, settings, text_turn, tool_turn};

/// FR-FU14: given a model that keeps each request and a middleware that keeps each step context
/// and prepared request, when a run of three steps executes, then each kept history is still the
/// one of its step, each request holds the whole history, and the request's JSON form is a list
#[test]
fn kept_requests_and_contexts_keep_their_history() {
    let model = Arc::new(ScriptedModel::new(vec![
        tool_turn(&[("c1", "noop", "{}")]),
        tool_turn(&[("c2", "noop", "{}")]),
        text_turn(&["done"], 10, 5),
    ]));
    let contexts: Arc<Mutex<Vec<StepContext>>> = Arc::default();
    let prepared: Arc<Mutex<Vec<PreparedRequest>>> = Arc::default();
    let mut keep = Middleware::default();
    let kept = Arc::clone(&contexts);
    keep.before_model = Some(Arc::new(move |ctx| {
        kept.lock().expect("unpoisoned").push(ctx);
        future::ready(Ok(Decision::Proceed)).boxed()
    }));
    let kept = Arc::clone(&prepared);
    keep.prepare_model = Some(Arc::new(move |_, request: PreparedRequest| {
        kept.lock().expect("unpoisoned").push(request.clone());
        future::ready(Ok(request)).boxed()
    }));
    let mut options = settings::<()>("shared");
    options.tools = vec![returning("noop", json!(null)).arc()];
    options.middleware = vec![keep];
    let agent = define_agent(model.clone(), Budget::new(3), options).expect("an agent");
    let result = block_on(agent.run("Go", RunOptions::default()).expect("the run starts").result());
    assert_eq!(result.stop_reason, Some(StopReason::End));

    let sent: Vec<History> = model.sent().into_iter().map(|request| request.messages).collect();
    assert_eq!(sent.iter().map(|history| history.len()).collect::<Vec<_>>(), [1, 3, 5]);
    assert_eq!(*sent[1], sent[2][..3]);
    assert_eq!(*sent[0], sent[1][..1]);
    let contexts = contexts.lock().expect("unpoisoned");
    let prepared = prepared.lock().expect("unpoisoned");
    for (index, history) in sent.iter().enumerate() {
        assert_eq!(contexts[index].messages, *history);
        assert_eq!(prepared[index].messages, *history);
    }
    assert_eq!(
        json!(sent[1]),
        json!([
            { "role": "user", "content": [{ "type": "text", "text": "Go" }] },
            {
                "role": "assistant",
                "content": [{ "type": "tool-call", "callId": "c1", "name": "noop", "input": "{}" }],
            },
            {
                "role": "tool",
                "content": [{
                    "type": "tool-result", "callId": "c1", "name": "noop", "kind": "value",
                    "output": null,
                }],
            },
        ])
    );
    let request = &model.sent()[2];
    let text = serde_json::to_string(request).expect("JSON");
    assert_eq!(serde_json::from_str::<ModelRequest>(&text).expect("a request"), *request);
    let messages = serde_json::to_string(&sent[2]).expect("JSON");
    assert!(text.starts_with(&format!("{{\"messages\":{messages},")));
}
