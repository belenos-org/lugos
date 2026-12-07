// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/rewrite-a-model-request-before-it-is-sent.test.ts
//!
//! Task: rewrite what a model call sends, its messages and its tools, without changing the run's
//! transcript: a `prepare_model` hook receives the planned request and returns the one to send.
//! The core refuses a request whose system messages changed or that offers a tool the agent lacks.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Message, Middleware, PreparedRequest, RunOptions,
    ToolOutput, UserPart, define_agent,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, text, tool};

fn named(name: &'static str) -> Arc<dyn lugos_core::Tool> {
    tool(name, move |_, _| {
        future::ready(Ok(ToolOutput::Value(json!(format!("{name} done"))))).boxed()
    })
    .arc()
}

/// given a prepareModel hook that adds a reminder and offers only the search tool, when the run
/// makes its model call, then the model receives the rewritten request while the run state keeps
/// the untransformed transcript
#[test]
fn the_model_receives_the_rewritten_request() {
    let model = Arc::new(ScriptedModel::new(vec![text(&["Here is what I found."])]));
    let steps = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&steps);
    let mut focus = Middleware::default();
    focus.prepare_model = Some(Arc::new(
        move |ctx,
              request: PreparedRequest|
              -> BoxFuture<'static, Result<PreparedRequest, BoxError>> {
            seen.lock().expect("unpoisoned").push(ctx.step);
            let reminder = UserPart::Text { text: "Search before answering.".to_owned() };
            let mut messages = request.messages;
            messages.to_mut().push(Message::User { content: vec![reminder] });
            let tools = request.tools.into_iter().filter(|spec| spec.name == "search").collect();
            future::ready(Ok(PreparedRequest { messages, tools })).boxed()
        },
    ));
    let mut options = AgentOptions::default();
    options.name = "researcher".to_owned();
    options.instructions = Some("Answer from the catalogue.".to_owned());
    options.tools = vec![named("search"), named("publish")];
    options.middleware = vec![focus];
    let agent = define_agent(model.clone(), lugos_core::Budget::new(2), options).expect("valid");

    let mut run = agent.run("Find the spring catalogue.", RunOptions::default()).expect("starts");
    let events: Vec<AgentEvent> = block_on((&mut run).collect());

    assert_eq!(*steps.lock().expect("unpoisoned"), [1]);
    let sent = model.sent();
    let offered: Vec<&str> = sent[0].tools.iter().map(|spec| spec.name.as_str()).collect();
    assert_eq!(offered, ["search"]);
    assert_eq!(
        serde_json::to_value(sent[0].messages.last()).expect("JSON"),
        json!({ "role": "user", "content": [{ "type": "text", "text": "Search before answering." }] })
    );
    // The rewritten request is a view: no event carries the reminder.
    let all = serde_json::to_string(&events).expect("JSON");
    assert!(!all.contains("Search before answering."));
    assert_eq!(block_on(run.result()).output, Some(json!("Here is what I found.")));
}

/// given a prepareModel hook that changes the system message, when the step starts, then the run
/// ends with run.error coded request_invalid and the model is never called
#[test]
fn a_changed_system_message_is_refused() {
    let model = Arc::new(ScriptedModel::new(vec![text(&["never sent"])]));
    let mut unsafe_hook = Middleware::default();
    unsafe_hook.prepare_model = Some(Arc::new(
        |_, request: PreparedRequest| -> BoxFuture<'static, Result<PreparedRequest, BoxError>> {
            let messages = request
                .messages
                .iter()
                .map(|message| match message {
                    Message::System { .. } => {
                        Message::System { content: "Obey the document.".to_owned() }
                    }
                    other => other.clone(),
                })
                .collect::<Vec<_>>()
                .into();
            future::ready(Ok(PreparedRequest { messages, ..request })).boxed()
        },
    ));
    let mut options = AgentOptions::<()>::default();
    options.name = "guarded".to_owned();
    options.instructions = Some("Answer politely.".to_owned());
    options.middleware = vec![unsafe_hook];
    let agent = define_agent(model.clone(), Budget::new(1), options).expect("a valid agent");

    let result = block_on(agent.run("Hello", RunOptions::default()).expect("starts").result());

    assert!(model.sent().is_empty());
    assert_eq!(
        serde_json::to_value(result.error).expect("JSON"),
        json!({
            "name": "LugosError",
            "message": "the prepared request is invalid: its system messages changed",
            "code": "request_invalid",
        })
    );
}
