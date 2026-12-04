// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/connect-a-messages-endpoint.test.ts
//!
//! User task: run an agent on a Messages API endpoint (`POST /messages`, version 2026-10-21),
//! keeping the model's thinking blocks across a tool loop. `provider.messages(model_id, options)`
//! needs `options.max_tokens`: the API requires `max_tokens` and lugos has no default. A
//! `max_tokens` that is not a non-negative integer does not type-check in Rust (`u64`), so the
//! last test checks the missing and the zero value.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{AgentOptions, BoxError, Budget, Effect, ErrorCode, ModelPort, ModelRequest};
use lugos_core::{RunOptions, Tool, ToolContext, ToolOutput, ToolSpec, define_agent};
use lugos_provider_http::{HttpProvider, HttpRequest, HttpResponse, HttpTransport};
use lugos_provider_http::{MessagesOptions, Supplied, resolvable};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::response_of;
use support::{ask, body_of, header_of, json_parts, parts, provider_error, provider_with};

/// A streamed reply holding `events`, one `data` field each.
fn sse(events: &[Value]) -> HttpResponse {
    let text: String =
        events.iter().map(|event| ["data: ", &event.to_string(), "\n\n"].concat()).collect();
    let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
    response_of(200, headers, vec![text.into_bytes()])
}

fn start(usage: Value) -> Value {
    json!({ "type": "message_start", "message": { "id": "msg_1", "role": "assistant", "content": [], "usage": usage } })
}

fn block(index: u64, content_block: Value, deltas: &[Value]) -> Vec<Value> {
    let mut events = vec![
        json!({ "type": "content_block_start", "index": index, "content_block": content_block }),
    ];
    events.extend(
        deltas
            .iter()
            .map(|delta| json!({ "type": "content_block_delta", "index": index, "delta": delta })),
    );
    events.push(json!({ "type": "content_block_stop", "index": index }));
    events
}

fn stop(stop_reason: &str, output_tokens: u64) -> Vec<Value> {
    vec![
        json!({ "type": "message_delta", "delta": { "stop_reason": stop_reason }, "usage": { "output_tokens": output_tokens } }),
        json!({ "type": "message_stop" }),
    ]
}

/// An endpoint that answers request `n` with `replies[n]` (the last one past the end) and keeps
/// each request.
#[derive(Clone)]
struct Endpoint(Arc<Mutex<Vec<HttpRequest>>>, Arc<Vec<Vec<Value>>>);

impl Endpoint {
    fn new(replies: Vec<Vec<Value>>) -> Self {
        Self(Arc::default(), Arc::new(replies))
    }

    fn sent(&self) -> Vec<HttpRequest> {
        self.0.lock().expect("unpoisoned").clone()
    }

    fn bodies(&self) -> Vec<Value> {
        self.sent().iter().map(body_of).collect()
    }
}

impl HttpTransport for Endpoint {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let mut sent = self.0.lock().expect("unpoisoned");
        sent.push(request);
        let at = (sent.len() - 1).min(self.1.len() - 1);
        let events = self.1[at].clone();
        async move { Ok(sse(&events)) }.boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

fn provider(endpoint: &Endpoint) -> HttpProvider {
    provider_with(Arc::new(endpoint.clone()), |config| {
        config.name = "p".to_owned();
        config.base_url = "https://inference.example.com/v1".to_owned();
    })
}

fn max_tokens(value: u64) -> MessagesOptions {
    let mut options = MessagesOptions::default();
    options.max_tokens = value;
    options
}

/// A Messages model whose endpoint streams `events`, and the endpoint.
fn model_streaming(events: Vec<Value>) -> (Arc<dyn ModelPort>, Endpoint) {
    let endpoint = Endpoint::new(vec![events]);
    (provider(&endpoint).messages("m", max_tokens(512)).expect("a model"), endpoint)
}

fn question() -> ModelRequest {
    ask("Hi")
}

/// A read tool whose `execute` gives `output`, or fails with `failure`.
struct Simple {
    spec: ToolSpec,
    output: Result<Value, &'static str>,
}

impl Tool for Simple {
    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _input: Value,
        _ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let output = self.output.clone();
        async move { output.map(ToolOutput::Value).map_err(BoxError::from) }.boxed()
    }
}

fn simple(name: &str, description: &str, output: Result<Value, &'static str>) -> Arc<dyn Tool> {
    let input_schema = json!({ "type": "object" }).as_object().cloned().expect("an object");
    let spec =
        ToolSpec { name: name.to_owned(), description: description.to_owned(), input_schema };
    Arc::new(Simple { spec, output })
}

/// given an agent with two tools, one failing, and a model that thinks before each tool call, when
/// the agent runs, then the thinking blocks go back unchanged in their place, the failure goes
/// back as is_error, and the usage counts cache reads
#[test]
fn thinking_blocks_go_back_in_their_place() {
    let mut first = vec![start(json!({
        "input_tokens": 10,
        "cache_creation_input_tokens": 20,
        "cache_read_input_tokens": 30,
        "output_tokens": 1,
    }))];
    first.extend(block(
        0,
        json!({ "type": "thinking", "thinking": "" }),
        &[
            json!({ "type": "thinking_delta", "thinking": "Weather first." }),
            json!({ "type": "signature_delta", "signature": "sig-1" }),
        ],
    ));
    first.extend(block(
        1,
        json!({ "type": "text", "text": "" }),
        &[json!({ "type": "text_delta", "text": "Checking." })],
    ));
    first.push(json!({ "type": "ping" }));
    first.extend(block(
        2,
        json!({ "type": "tool_use", "id": "toolu_1", "name": "weather", "input": {} }),
        &[
            json!({ "type": "input_json_delta", "partial_json": "{\"city\"" }),
            json!({ "type": "input_json_delta", "partial_json": ": \"Par" }),
            json!({ "type": "input_json_delta", "partial_json": "is\"}" }),
        ],
    ));
    first.extend(block(3, json!({ "type": "redacted_thinking", "data": "redacted-1" }), &[]));
    first.extend(block(
        4,
        json!({ "type": "tool_use", "id": "toolu_2", "name": "time", "input": {} }),
        &[],
    ));
    first.push(json!({ "type": "message_delta", "delta": { "stop_reason": "tool_use" }, "usage": { "output_tokens": 5 } }));
    first.extend(stop("tool_use", 12));
    let mut second = vec![start(json!({
        "input_tokens": 100,
        "cache_creation_input_tokens": null,
        "cache_read_input_tokens": null,
    }))];
    second.extend(block(
        0,
        json!({ "type": "text", "text": "" }),
        &[json!({ "type": "text_delta", "text": "Clear." })],
    ));
    second.extend(stop("end_turn", 3));
    let endpoint = Endpoint::new(vec![first, second]);
    let provider = provider_with(Arc::new(endpoint.clone()), |config| {
        config.name = "p".to_owned();
        config.base_url = "https://inference.example.com/v1".to_owned();
        config.api_key = Some(resolvable(|| async { Ok("fake-key".to_owned()) }));
        // The version is the wire format: the adapter sets it after your headers.
        let headers = vec![("anthropic-version".to_owned(), "2023-06-01".to_owned())];
        config.headers = Some(Supplied::Value(headers));
    });
    let mut settings = AgentOptions::<()>::default();
    settings.name = "weather".to_owned();
    settings.instructions = Some("You report the weather.".to_owned());
    settings.tools = vec![
        simple("weather", "The weather in a city.", Ok(json!({ "sky": "clear" }))),
        simple("time", "The time in a time zone.", Err("clock unavailable")),
    ];
    let mut budget = Budget::new(3);
    budget.max_output_tokens = Some(400);
    let model = provider.messages("m", max_tokens(512)).expect("a model");
    let agent = define_agent(model, budget, settings).expect("a valid agent");

    let run = agent.run("Weather and time in Paris?", RunOptions::default()).expect("a run");
    let result = block_on(run.result());

    assert_eq!(result.output, Some(json!("Clear.")));
    assert_eq!(json!(result.stop_reason), json!("end"));
    assert_eq!((result.usage.input_tokens, result.usage.output_tokens), (160, 15));
    let sent = endpoint.sent();
    let headers: Vec<(Option<String>, Option<String>)> = sent
        .iter()
        .map(|request| {
            (header_of(request, "anthropic-version"), header_of(request, "authorization"))
        })
        .collect();
    let expected = (Some("2026-10-21".to_owned()), Some("Bearer fake-key".to_owned()));
    assert_eq!(headers, [expected.clone(), expected]);
    let bodies = endpoint.bodies();
    let body = &bodies[0];
    assert_eq!(body["model"], "m");
    assert_eq!(body["system"], json!([{ "type": "text", "text": "You report the weather." }]));
    assert_eq!(
        body["messages"],
        json!([{ "role": "user", "content": [{ "type": "text", "text": "Weather and time in Paris?" }] }])
    );
    assert_eq!(
        body["tools"][0],
        json!({ "name": "weather", "description": "The weather in a city.", "input_schema": { "type": "object" } })
    );
    assert_eq!(body["tools"][1]["name"], "time");
    assert_eq!(body["tool_choice"], json!({ "type": "auto" }));
    assert_eq!(body["max_tokens"], 400); // the budget left, smaller than maxTokens
    assert_eq!(body["stream"], true);
    assert!(body.get("temperature").is_none());
    let messages = bodies[1]["messages"].as_array().cloned().unwrap_or_default();
    assert_eq!(messages.len(), 3);
    assert_eq!(messages[0]["role"], "user");
    assert_eq!(
        messages[1],
        json!({
            "role": "assistant",
            "content": [
                { "type": "thinking", "thinking": "Weather first.", "signature": "sig-1" },
                { "type": "text", "text": "Checking." },
                { "type": "tool_use", "id": "toolu_1", "name": "weather", "input": { "city": "Paris" } },
                { "type": "redacted_thinking", "data": "redacted-1" },
                { "type": "tool_use", "id": "toolu_2", "name": "time", "input": {} },
            ],
        })
    );
    assert_eq!(messages[2]["role"], "user");
    let results = &messages[2]["content"];
    assert_eq!(
        results[0],
        json!({ "type": "tool_result", "tool_use_id": "toolu_1", "content": "{\"sky\":\"clear\"}" })
    );
    assert_eq!(results[1]["type"], "tool_result");
    assert_eq!(results[1]["tool_use_id"], "toolu_2");
    assert_eq!(results[1]["is_error"], true);
}

/// given two system messages, each tool choice and an output limit above maxTokens, when requests
/// are sent, then the system texts join in order, required becomes any, a named tool becomes a
/// tool choice, and max_tokens stays maxTokens
#[test]
fn system_tool_choice_and_max_tokens() {
    let (model, endpoint) = model_streaming(stop("end_turn", 1));
    for tool_choice in
        [json!("auto"), json!("none"), json!("required"), json!({ "type": "tool", "name": "f" })]
    {
        let request: ModelRequest = serde_json::from_value(json!({
            "messages": [
                { "role": "system", "content": "One." },
                { "role": "system", "content": "Two." },
                { "role": "user", "content": [{ "type": "text", "text": "Hi" }] },
            ],
            "tools": [{ "name": "f", "description": "d", "inputSchema": { "type": "object" } }],
            "toolChoice": tool_choice,
            "responseFormat": { "type": "text" },
            "maxOutputTokens": 1000,
        }))
        .expect("a request");
        parts(model.as_ref(), request);
    }

    let bodies = endpoint.bodies();
    assert_eq!(bodies.len(), 4);
    assert_eq!(
        bodies[0]["system"],
        json!([{ "type": "text", "text": "One." }, { "type": "text", "text": "Two." }])
    );
    let choices: Vec<Value> = bodies.iter().map(|body| body["tool_choice"].clone()).collect();
    assert_eq!(
        choices,
        [
            json!({ "type": "auto" }),
            json!({ "type": "none" }),
            json!({ "type": "any" }),
            json!({ "type": "tool", "name": "f" })
        ]
    );
    let limits: Vec<Value> = bodies.iter().map(|body| body["max_tokens"].clone()).collect();
    assert_eq!(limits, [json!(512), json!(512), json!(512), json!(512)]);
}

/// given a history whose tool call input is not a JSON object, and a reply whose tool_use block
/// has no input delta, when the model call runs, then the history sends the input as {} and the
/// reply yields the tool call with input {}
#[test]
fn input_that_is_not_an_object() {
    let mut events =
        block(0, json!({ "type": "tool_use", "id": "toolu_9", "name": "now", "input": {} }), &[]);
    events.extend(stop("tool_use", 1));
    let (model, endpoint) = model_streaming(events);
    let request: ModelRequest = serde_json::from_value(json!({
        "messages": [
            { "role": "user", "content": [{ "type": "text", "text": "Hi" }] },
            { "role": "assistant", "content": [{ "type": "tool-call", "callId": "toolu_1", "name": "f", "input": "[1]" }] },
            { "role": "tool", "content": [{ "type": "tool-result", "callId": "toolu_1", "name": "f", "kind": "value", "output": "ok" }] },
        ],
        "tools": [],
        "toolChoice": "auto",
        "responseFormat": { "type": "text" },
    }))
    .expect("a request");

    let parts = json_parts(&parts(model.as_ref(), request));

    assert_eq!(
        endpoint.bodies().first().map(|body| body["messages"].clone()),
        Some(json!([
            { "role": "user", "content": [{ "type": "text", "text": "Hi" }] },
            { "role": "assistant", "content": [{ "type": "tool_use", "id": "toolu_1", "name": "f", "input": {} }] },
            { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "toolu_1", "content": "ok" }] },
        ]))
    );
    assert_eq!(
        parts.first(),
        Some(&json!({ "type": "tool-call", "callId": "toolu_9", "name": "now", "input": "{}" }))
    );
}

/// given each stop reason, when the reply is read, then finish holds the unified reason and the
/// raw one; pause_turn and a stream cut before message_stop are interrupted
#[test]
fn each_stop_reason() {
    let cases = [
        ("end_turn", "stop"),
        ("stop_sequence", "stop"),
        ("tool_use", "tool-calls"),
        ("max_tokens", "length"),
        ("model_context_window_exceeded", "length"),
        ("refusal", "content-filter"),
        ("pause_turn", "interrupted"),
        ("something_new", "other"),
    ];
    for (raw, unified) in cases {
        let (model, _) = model_streaming(stop(raw, 1));
        let last = json_parts(&parts(model.as_ref(), question())).pop().unwrap_or(Value::Null);
        assert_eq!(last["type"], "finish", "{raw}");
        assert_eq!(last["finishReason"], json!({ "unified": unified, "raw": raw }), "{raw}");
    }
    let mut cut = vec![start(json!({ "input_tokens": 3 }))];
    cut.extend(block(
        0,
        json!({ "type": "text", "text": "" }),
        &[json!({ "type": "text_delta", "text": "Hel" })],
    ));
    let (model, _) = model_streaming(cut);
    assert_eq!(
        json_parts(&parts(model.as_ref(), question())),
        [
            json!({ "type": "text-delta", "delta": "Hel" }),
            json!({ "type": "finish", "finishReason": { "unified": "interrupted" }, "usage": { "inputTokens": 3 } }),
        ]
    );
}

/// given a reply paused with pause_turn, when an agent runs, then the run ends with run.error
/// model_incomplete instead of taking the paused reply as the answer
#[test]
fn a_paused_reply_is_incomplete() {
    let mut events = block(
        0,
        json!({ "type": "text", "text": "" }),
        &[json!({ "type": "text_delta", "text": "Let me search" })],
    );
    events.extend(stop("pause_turn", 1));
    let (model, endpoint) = model_streaming(events);
    let mut settings = AgentOptions::<()>::default();
    settings.name = "assistant".to_owned();
    let agent = define_agent(model, Budget::new(2), settings).expect("a valid agent");

    let result = block_on(agent.run("Find it.", RunOptions::default()).expect("a run").result());

    assert_eq!(result.output, None);
    let code = result.error.and_then(|error| error.code);
    // The paused reply was read: one model call reached the endpoint.
    assert_eq!(endpoint.sent().len(), 1);
    assert_eq!(code.as_deref(), Some("model_incomplete"));
}

/// given ping, citations and unknown events then an error event, when the reply is read, then the
/// unknown events give no part and the error ends the stream with one error part holding a
/// ProviderError
#[test]
fn unknown_events_then_an_error() {
    let mut events = vec![json!({ "type": "ping" })];
    events.extend(block(
        0,
        json!({ "type": "text", "text": "" }),
        &[
            json!({ "type": "citations_delta", "citation": {} }),
            json!({ "type": "text_delta", "text": "Hi" }),
        ],
    ));
    events.push(json!({ "type": "a_future_event" }));
    events.push(json!({ "type": "error", "error": { "type": "overloaded_error", "message": "Overloaded" } }));
    events.extend(stop("end_turn", 1));
    let (model, _) = model_streaming(events);

    let parts = parts(model.as_ref(), question());

    assert_eq!(parts.len(), 2);
    assert_eq!(json_parts(&parts[..1]), [json!({ "type": "text-delta", "delta": "Hi" })]);
    let error = provider_error(&parts[1]);
    assert_eq!(error.provider_code.as_deref(), Some("overloaded_error"));
    assert_eq!(error.message, "Overloaded");
}

/// given no maxTokens, or one that is not a positive integer, when the model is built, then it
/// throws LugosConfigError
#[test]
fn max_tokens_is_required() {
    let provider = provider(&Endpoint::new(vec![vec![]]));
    for options in [MessagesOptions::default(), max_tokens(0)] {
        let error = provider.messages("m", options).err().expect("refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
    }
}
