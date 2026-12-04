// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/endpoints/caller-identity.test.ts
//!
//! FR-ID3 (ADR 0012, sections 4 and 6): two concurrent runs of one agent, each with a per-run
//! model whose headers and body carry its own caller identity. A recording transport answers a
//! tool call first and text once the tool result is in the history, and keeps each request.

mod support;

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentOptions, BoxError, Budget, Effect, JournalEntry, RunOptions, RunResult, Save, SavePort,
    StopReason, Tool, ToolContext, ToolOutput, ToolSpec, Written, define_agent,
};
use lugos_provider_http::{
    HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, ModelOptions, Supplied,
    http_provider,
};
use lugos_testing::{fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{body_of, header_of, response_of};

const TOOL_CALL_STREAM: &str = concat!(
    "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"lookup\",\"arguments\":\"{}\"}}]},\"finish_reason\":null}]}\n\n",
    "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n",
    "data: [DONE]\n\n",
);
const TEXT_STREAM: &str = concat!(
    "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Done.\"},\"finish_reason\":null}]}\n\n",
    "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
    "data: [DONE]\n\n",
);

/// A chat-completions transport: a tool call until the history holds a tool result, then text.
#[derive(Clone, Default)]
struct Recording(Arc<Mutex<Vec<HttpRequest>>>);

impl HttpTransport for Recording {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let body: Value = serde_json::from_slice(&request.body).unwrap_or_default();
        let messages = body["messages"].as_array().cloned().unwrap_or_default();
        let answered = messages.iter().any(|message| message["role"] == json!("tool"));
        self.0.lock().expect("unpoisoned").push(request);
        let stream = if answered { TEXT_STREAM } else { TOOL_CALL_STREAM };
        let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
        async move { Ok(response_of(200, headers, vec![stream.as_bytes().to_vec()])) }.boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

/// A save port that keeps every save a durable run makes.
#[derive(Default)]
struct Saves(Mutex<Vec<Save>>);

impl SavePort for Saves {
    fn journal(&self) -> &[JournalEntry] {
        &[]
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        self.0.lock().expect("unpoisoned").push(save);
        future::ready(Ok(Written::Ok)).boxed()
    }
}

/// A `read` tool that looks something up.
struct Lookup;

impl Tool for Lookup {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({
            "name": "lookup",
            "description": "Looks something up.",
            "inputSchema": { "type": "object" }
        }))
        .expect("a spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _input: Value,
        _ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok(ToolOutput::Value(json!("found")))).boxed()
    }
}

/// FR-ID3: given one provider and two concurrent runs with per-run models whose headers and body
/// carry u1 and u2, when both run to the end, then every request of the first run carries only u1,
/// every request of the second only u2, and no event, RunResult or serialized state holds either
#[test]
fn caller_identity_per_run() {
    let recording = Recording::default();
    let mut config =
        HttpProviderConfig::new("https://h.example.invalid/v1", Arc::new(recording.clone()));
    config.name = "p".to_owned();
    let provider = http_provider(config).expect("a provider");
    let mut options = AgentOptions::<()>::default();
    options.name = "a".to_owned();
    options.tools = vec![Arc::new(Lookup)];
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("id-")));
    let agent = define_agent(
        provider.chat("m", ModelOptions::default()).expect("a model"),
        Budget::new(3),
        options,
    )
    .expect("an agent");
    let ports = [Arc::new(Saves::default()), Arc::new(Saves::default())];
    let run_as = |user: &str, port: &Arc<Saves>| {
        let mut own = ModelOptions::default();
        own.headers = Some(Supplied::Value(vec![("x-user".to_owned(), user.to_owned())]));
        own.body = Some(Supplied::Value(
            json!({ "safety_identifier": user }).as_object().cloned().expect("an object"),
        ));
        let mut run = RunOptions::default();
        run.model = Some(provider.chat("m", own).expect("a model"));
        run.durable = Some(Arc::clone(port) as Arc<dyn SavePort>);
        run
    };

    let first = agent.run("First question.", run_as("u1", &ports[0])).expect("a run");
    let second = agent.run("Second question.", run_as("u2", &ports[1])).expect("a run");
    let (first_events, second_events) =
        block_on(future::join(first.collect::<Vec<_>>(), second.collect::<Vec<_>>()));
    let results = [RunResult::from_events(&first_events), RunResult::from_events(&second_events)];
    for result in &results {
        assert_eq!(result.stop_reason, Some(StopReason::End));
        assert_eq!(result.output, Some(json!("Done.")));
    }

    let sent = recording.0.lock().expect("unpoisoned").clone();
    assert_eq!(sent.len(), 4);
    for (question, own, other) in
        [("First question.", "u1", "u2"), ("Second question.", "u2", "u1")]
    {
        let requests: Vec<&HttpRequest> =
            sent.iter().filter(|request| body_of(request).to_string().contains(question)).collect();
        assert_eq!(requests.len(), 2);
        for request in requests {
            assert_eq!(header_of(request, "x-user").as_deref(), Some(own));
            assert_eq!(body_of(request)["safety_identifier"], json!(own));
            assert!(!String::from_utf8_lossy(&request.body).contains(other));
            let values: Vec<&str> =
                request.headers.iter().map(|(_, value)| value.as_str()).collect();
            assert!(!values.join("\n").contains(other));
        }
    }

    let states: Vec<Value> = ports
        .iter()
        .flat_map(|port| {
            let saves = port.0.lock().expect("unpoisoned");
            saves
                .iter()
                .filter_map(|save| match save {
                    Save::Checkpoint { state, .. }
                    | Save::Interrupt { state }
                    | Save::End { state, .. } => Some(json!(state)),
                    _ => None,
                })
                .collect::<Vec<_>>()
        })
        .collect();
    assert!(!states.is_empty());
    let serialized = json!([first_events, second_events, results, states]).to_string();
    assert!(!serialized.contains("u1"));
    assert!(!serialized.contains("u2"));
}
