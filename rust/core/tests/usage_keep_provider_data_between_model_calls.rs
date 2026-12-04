// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/keep-provider-data-between-model-calls.test.ts
//!
//! Task: write a model adapter for a provider that returns state the next model call must send
//! back unchanged (thinking blocks and their signatures, encrypted reasoning items). The adapter
//! streams it as a provider-data part; the core keeps it first in the assistant message, sends it
//! back in the history, and never puts it in an event.
//!
//! Provider data is a `serde_json::Value`, which is always JSON: the reference's test of provider
//! data that JSON cannot carry has no Rust counterpart.

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Effect, Message, ModelPort, ModelRequest,
    ModelStreamPart, ProviderData, RunOptions, Tool, ToolContext, ToolOutput, ToolSpec,
    define_agent,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// A scripted model: model call n streams turn n and keeps the request it received.
struct ScriptedModel {
    turns: Vec<Vec<ModelStreamPart>>,
    requests: Mutex<Vec<ModelRequest>>,
}

impl ModelPort for ScriptedModel {
    fn id(&self) -> &str {
        "acme:thinking"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut requests = self.requests.lock().expect("unpoisoned");
        requests.push(request);
        let turn = self.turns.get(requests.len() - 1).cloned().expect("a scripted turn");
        stream::iter(turn).boxed()
    }
}

struct Lookup;

impl Tool for Lookup {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({ "name": "lookup", "description": "Look a word up.", "inputSchema": { "type": "object" } }))
            .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok(ToolOutput::Value(json!("a small domestic feline")))).boxed()
    }
}

fn parts(value: Value) -> Vec<ModelStreamPart> {
    serde_json::from_value(value).expect("stream parts")
}

/// given a reply that starts its text with provider data, when the next model call is made, then
/// its history holds the provider data first in the assistant message, in arrival order, and no
/// event holds it
#[test]
fn provider_data_is_sent_back_first_and_kept_out_of_events() {
    // `source` names the wire format and provider; an adapter sends back only its own parts.
    let thinking =
        ProviderData { source: "messages/acme".to_owned(), data: json!({ "signature": "sig-1" }) };
    let reasoning =
        ProviderData { source: "messages/acme".to_owned(), data: json!({ "encrypted": "enc-2" }) };
    let mut first = vec![ModelStreamPart::TextDelta { delta: "Let me check.".to_owned() }];
    first.push(ModelStreamPart::ProviderData(thinking.clone()));
    first.extend(parts(json!([
        { "type": "tool-call", "callId": "c1", "name": "lookup", "input": r#"{"word":"cat"}"# },
    ])));
    first.push(ModelStreamPart::ProviderData(reasoning.clone()));
    first.extend(parts(json!([
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])));
    let second = parts(json!([
        { "type": "text-delta", "delta": "A cat is a small feline." },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ]));
    let model =
        Arc::new(ScriptedModel { turns: vec![first, second], requests: Mutex::new(Vec::new()) });
    let mut options = AgentOptions::<()>::default();
    options.name = "dictionary".to_owned();
    options.tools = vec![Arc::new(Lookup)];
    let agent = define_agent(model.clone(), Budget::new(2), options).expect("a valid agent");

    let run = agent.run("What is a cat?", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.collect());

    let reply: Message = serde_json::from_value(json!({
        "role": "assistant",
        "content": [
            { "type": "provider-data", "source": "messages/acme", "data": { "signature": "sig-1" } },
            { "type": "provider-data", "source": "messages/acme", "data": { "encrypted": "enc-2" } },
            { "type": "text", "text": "Let me check." },
            { "type": "tool-call", "callId": "c1", "name": "lookup", "input": r#"{"word":"cat"}"# },
        ],
    }))
    .expect("an assistant message");
    let requests = model.requests.lock().expect("unpoisoned").clone();
    assert_eq!(requests[1].messages[1], reply);
    let text = serde_json::to_string(&events).expect("JSON");
    assert!(!text.contains("sig-1"));
    assert!(!text.contains("enc-2"));
    let last = serde_json::to_value(events.last()).expect("JSON");
    assert_eq!(last["type"], json!("run.finished"));
    assert_eq!(last["stopReason"], json!("end"));
}
