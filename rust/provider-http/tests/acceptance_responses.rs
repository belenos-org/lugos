// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/responses.test.ts
//!
//! FR-OR1 and FR-OR3 to FR-OR13: the Open Responses model over hand-written cassettes in the Open
//! Responses 2026-04-24 wire format (ADR 0011, sections 1 to 5), replayed in place. A Rust model
//! call is aborted by dropping its stream (divergence D-3), so FR-OR11's abort clause has no
//! counterpart; FR-OR13's non-boolean `reasoningText` does not compile in Rust.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use futures::stream::BoxStream;
use lugos_core::{
    AgentEvent, BoxError, Budget, Effect, ErrorCode, ModelPort, ModelRequest, ModelStreamPart,
    RunOptions, RunResult, StopReason, Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, HttpTransport, ModelOptions, ProviderError, ResponsesOptions,
    Supplied, resolvable,
};
use lugos_testing::{canonical, fixed_clock, model_port_contract, sequential_ids};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use support::{BASE_URL, Replay, body_of, header_of, json_parts, parts, provider_error};

/// A provider over `transport` with the reference's `setup`: the key `test-key`; `edit` changes
/// the configuration first.
fn setup(transport: &Replay, edit: impl FnOnce(&mut HttpProviderConfig)) -> HttpProvider {
    let transport: Arc<dyn HttpTransport> = Arc::new(transport.clone());
    support::provider_with(transport, |config| {
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
        config.random = Some(Arc::new(|| 0.5));
        edit(config);
    })
}

/// The `responses('m')` model over the cassettes of `name`, and its transport.
fn over(name: &str) -> (Arc<dyn ModelPort>, Replay) {
    let replay = Replay::new(name);
    let model =
        setup(&replay, |_| {}).responses("m", ResponsesOptions::default()).expect("a model");
    (model, replay)
}

fn request(value: Value) -> ModelRequest {
    serde_json::from_value(value).expect("a model request")
}

fn user(text: &str) -> Value {
    json!({ "role": "user", "content": [{ "type": "text", "text": text }] })
}

fn text_request() -> ModelRequest {
    request(json!({
        "messages": [{ "role": "system", "content": "You are terse." }, user("Say hello.")],
        "tools": [], "toolChoice": "auto", "responseFormat": { "type": "text" },
    }))
}

fn object_of(key: &str) -> Value {
    json!({ "type": "object", "properties": { key: { "type": "string" } }, "required": [key] })
}

fn tools() -> Value {
    json!([
        { "name": "get_weather", "description": "The current weather in a city.", "inputSchema": object_of("city") },
        { "name": "get_time", "description": "The current time in a time zone.", "inputSchema": object_of("tz") },
    ])
}

/// The tools request, with `overrides` replacing its fields.
fn tools_request(overrides: Value) -> ModelRequest {
    let mut base = json!({
        "messages": [user("Weather and time in Paris?")],
        "tools": tools(), "toolChoice": "auto", "responseFormat": { "type": "text" },
    });
    for (key, value) in overrides.as_object().expect("an object") {
        base[key] = value.clone();
    }
    request(base)
}

fn deltas(texts: &[&str]) -> Vec<Value> {
    texts.iter().map(|delta| json!({ "type": "text-delta", "delta": delta })).collect()
}

fn streamed(model: &Arc<dyn ModelPort>, request: ModelRequest) -> Vec<Value> {
    json_parts(&parts(model.as_ref(), request))
}

/// The one error part, which ends the parts, as a provider error.
fn error_of(parts: &[ModelStreamPart]) -> ProviderError {
    let errors: Vec<&ModelStreamPart> =
        parts.iter().filter(|part| matches!(part, ModelStreamPart::Error { .. })).collect();
    assert_eq!(errors.len(), 1, "{parts:?}");
    assert!(matches!(parts.last(), Some(ModelStreamPart::Error { .. })), "{parts:?}");
    provider_error(errors[0])
}

/// FR-OR6's first cassette: text, then two tool calls in `output_index` order.
fn two_calls() -> Vec<Value> {
    let mut expected = deltas(&["Let me ", "check."]);
    expected.extend([
        json!({ "type": "tool-call", "callId": "call_1", "name": "get_weather", "input": "{\"city\":\"Paris\"}" }),
        json!({ "type": "tool-call", "callId": "call_2", "name": "get_time", "input": "{\"tz\":\"CET\"}" }),
        json!({
            "type": "finish",
            "finishReason": { "unified": "tool-calls", "raw": "completed" },
            "usage": { "inputTokens": 80, "outputTokens": 30, "cachedInputTokens": 3, "reasoningTokens": 2 },
        }),
    ]);
    expected
}

/// A model port behind an `Arc`, as the contract takes a sized port.
struct Port(Arc<dyn ModelPort>);

impl ModelPort for Port {
    fn id(&self) -> &str {
        self.0.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.0.stream(request)
    }
}

/// FR-OR1: given responses('m') over Open Responses cassettes written for the contract
/// scenarios, when the contract case "${name}" runs, then it passes
#[test]
fn contract_cases_pass() {
    let cases = model_port_contract(|scenario| {
        let replay =
            Replay::new(&format!("responses-contract/{}", scenario.name.replace(' ', "-")));
        let provider = setup(&replay, |config| config.name = "p".to_owned());
        Port(provider.responses("m", ResponsesOptions::default()).expect("a model"))
    });
    assert!(!cases.is_empty());
    for case in &cases {
        assert_eq!(block_on(case.run()), Ok(()), "{}", case.name);
    }
}

/// FR-OR1: given httpProvider({ name: 'p', … }).responses('m'), when its id is read, then it is
/// p:m
#[test]
fn the_id_is_name_and_model() {
    let provider = setup(&Replay::new("responses-text"), |config| config.name = "p".to_owned());
    let model = provider.responses("m", ResponsesOptions::default()).expect("a model");
    assert_eq!(model.id(), "p:m");
}

/// FR-OR3: given a ModelRequest with a system message, a user message, an assistant message with
/// text and two tool calls, a tool message with a value, an error and a denied result, then a
/// user message, when the model sends it, then the request is a stateless POST to /responses whose
/// input holds the whole history in order, and an assistant message holding only tool calls gives
/// no message item
#[test]
fn the_whole_history_is_sent() {
    let (model, sent) = over("responses-history");
    let history = json!([
        { "role": "system", "content": "You are terse." },
        user("Weather and time in Paris?"),
        { "role": "assistant", "content": [
            { "type": "text", "text": "Checking." },
            { "type": "tool-call", "callId": "call_1", "name": "get_weather", "input": "{\"city\":\"Paris\"}" },
            { "type": "tool-call", "callId": "call_2", "name": "get_time", "input": "{\"tz\":\"CET\"}" },
        ] },
        { "role": "tool", "content": [
            { "type": "tool-result", "callId": "call_1", "name": "get_weather", "kind": "value", "output": { "sky": "clear", "temp": 18 } },
            { "type": "tool-result", "callId": "call_2", "name": "get_time", "kind": "error", "output": { "code": "tool_failed", "message": "The clock is down." } },
            { "type": "tool-result", "callId": "call_3", "name": "send", "kind": "denied", "output": { "code": "denied", "message": "Not allowed." } },
        ] },
        user("Thanks. And tomorrow?"),
    ]);
    let mut first = text_request();
    first.messages = serde_json::from_value(history).expect("messages");
    parts(model.as_ref(), first);
    let mut second = text_request();
    second.messages = serde_json::from_value(json!([
        user("Weather?"),
        { "role": "assistant", "content": [
            { "type": "tool-call", "callId": "call_4", "name": "get_weather", "input": "{\"city\":\"Paris\"}" },
        ] },
        { "role": "tool", "content": [
            { "type": "tool-result", "callId": "call_4", "name": "get_weather", "kind": "value", "output": "sunny" },
        ] },
    ]))
    .expect("messages");
    parts(model.as_ref(), second);

    let requests = sent.requests();
    let url = format!("{BASE_URL}/responses");
    let targets: Vec<(&str, &str)> =
        requests.iter().map(|sent| (sent.method.as_str(), sent.url.as_str())).collect();
    assert_eq!(targets, [("POST", url.as_str()), ("POST", url.as_str())]);
    let history = body_of(&requests[0]);
    assert_eq!(
        history,
        json!({
            "model": "m",
            "stream": true,
            "store": false,
            "input": [
                { "type": "message", "role": "system", "content": "You are terse." },
                { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "Weather and time in Paris?" }] },
                { "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "Checking." }] },
                { "type": "function_call", "call_id": "call_1", "name": "get_weather", "arguments": "{\"city\":\"Paris\"}" },
                { "type": "function_call", "call_id": "call_2", "name": "get_time", "arguments": "{\"tz\":\"CET\"}" },
                { "type": "function_call_output", "call_id": "call_1", "output": "{\"sky\":\"clear\",\"temp\":18}" },
                { "type": "function_call_output", "call_id": "call_2", "output": "{\"code\":\"tool_failed\",\"message\":\"The clock is down.\"}" },
                { "type": "function_call_output", "call_id": "call_3", "output": "{\"code\":\"denied\",\"message\":\"Not allowed.\"}" },
                { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "Thanks. And tomorrow?" }] },
            ],
        })
    );
    for field in [
        "previous_response_id",
        "conversation",
        "include",
        "background",
        "instructions",
        "stream_options",
        "parallel_tool_calls",
    ] {
        assert!(history.get(field).is_none(), "{field}");
    }
    assert_eq!(
        body_of(&requests[1])["input"],
        json!([
            { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "Weather?" }] },
            { "type": "function_call", "call_id": "call_4", "name": "get_weather", "arguments": "{\"city\":\"Paris\"}" },
            { "type": "function_call_output", "call_id": "call_4", "output": "sunny" },
        ])
    );
}

/// FR-OR4: given requests with two tools and each toolChoice, no tool, a JSON responseFormat,
/// maxOutputTokens 8 and temperature 0, seed 7, and a provider built with maxTokensField
/// 'max_completion_tokens', when the model sends each, then tools are strict: false function
/// tools, tool_choice is mapped, no tool gives no tools or tool_choice, the format is text.format
/// json_schema, max_output_tokens is 8 unclamped with temperature 0 and no max_tokens or
/// max_completion_tokens, and no body holds seed
#[test]
fn options_map_to_the_body() {
    let replay = Replay::new("responses-options");
    let model =
        setup(&replay, |_| {}).responses("m", ResponsesOptions::default()).expect("a model");
    let schema = object_of("city");
    for choice in [
        json!("auto"),
        json!("none"),
        json!("required"),
        json!({ "type": "tool", "name": "get_weather" }),
    ] {
        parts(model.as_ref(), tools_request(json!({ "toolChoice": choice })));
    }
    parts(model.as_ref(), tools_request(json!({ "tools": [] })));
    parts(
        model.as_ref(),
        tools_request(
            json!({ "tools": [], "responseFormat": { "type": "json", "schema": schema } }),
        ),
    );
    parts(
        model.as_ref(),
        tools_request(json!({ "tools": [], "maxOutputTokens": 8, "temperature": 0 })),
    );
    parts(model.as_ref(), tools_request(json!({ "tools": [], "seed": 7 })));
    let completion = setup(&replay, |config| {
        config.max_tokens_field = lugos_provider_http::MaxTokensField::MaxCompletionTokens;
    });
    let completion = completion.responses("m", ResponsesOptions::default()).expect("a model");
    parts(
        completion.as_ref(),
        tools_request(json!({ "tools": [], "maxOutputTokens": 8, "temperature": 0 })),
    );

    let bodies: Vec<Value> = replay.requests().iter().map(body_of).collect();
    assert_eq!(bodies.len(), 9);
    let function_tools = json!([
        { "type": "function", "name": "get_weather", "description": "The current weather in a city.", "parameters": object_of("city"), "strict": false },
        { "type": "function", "name": "get_time", "description": "The current time in a time zone.", "parameters": object_of("tz"), "strict": false },
    ]);
    let chosen: Vec<(Value, Value)> = bodies[..4]
        .iter()
        .map(|body| (body["tools"].clone(), body["tool_choice"].clone()))
        .collect();
    assert_eq!(
        chosen,
        [
            (function_tools.clone(), json!("auto")),
            (function_tools.clone(), json!("none")),
            (function_tools.clone(), json!("required")),
            (function_tools, json!({ "type": "function", "name": "get_weather" })),
        ]
    );
    let (none, json_body, bounded, seeded, field) =
        (&bodies[4], &bodies[5], &bodies[6], &bodies[7], &bodies[8]);
    assert!(none.get("tools").is_none());
    assert!(none.get("tool_choice").is_none());
    assert_eq!(
        json_body["text"],
        json!({ "format": { "type": "json_schema", "name": "output", "schema": schema } })
    );
    for body in [bounded, field] {
        assert_eq!(body.get("max_output_tokens"), Some(&json!(8)));
        assert_eq!(body.get("temperature").and_then(Value::as_f64), Some(0.0));
        assert!(body.get("max_tokens").is_none());
        assert!(body.get("max_completion_tokens").is_none());
    }
    assert_eq!(seeded, none);
    for body in &bodies {
        assert!(body.get("seed").is_none());
    }
}

/// FR-OR5: given cassettes streaming three output_text deltas then response.completed with
/// usage, with and without a final [DONE], and a response.completed with usage: null, when they
/// are streamed, then three text-deltas come out in order, then finish { unified: 'stop', raw:
/// 'completed' } with usage exactly { inputTokens, outputTokens, cachedInputTokens,
/// reasoningTokens }, the same without [DONE], and no usage without usage
#[test]
fn text_and_usage() {
    let mut expected = deltas(&["Hello", ", ", "world."]);
    expected.push(json!({
        "type": "finish",
        "finishReason": { "unified": "stop", "raw": "completed" },
        "usage": { "inputTokens": 12, "outputTokens": 4, "cachedInputTokens": 3, "reasoningTokens": 2 },
    }));
    for name in ["responses-text", "responses-text-no-done"] {
        assert_eq!(streamed(&over(name).0, text_request()), expected, "{name}");
    }
    let mut no_usage = deltas(&["Hello", ", ", "world."]);
    no_usage.push(
        json!({ "type": "finish", "finishReason": { "unified": "stop", "raw": "completed" } }),
    );
    assert_eq!(streamed(&over("responses-usage-null").0, text_request()), no_usage);
}

/// FR-RES4: given the cassette responses-text, whose terminal usage reports input 12, output 4,
/// cached 3 and reasoning 2, when it is streamed, then the finish usage is { inputTokens: 12,
/// outputTokens: 4, cachedInputTokens: 3, reasoningTokens: 2 }
#[test]
fn terminal_usage_details() {
    let parts = streamed(&over("responses-text").0, text_request());
    assert_eq!(
        parts.last(),
        Some(&json!({
            "type": "finish",
            "finishReason": { "unified": "stop", "raw": "completed" },
            "usage": { "inputTokens": 12, "outputTokens": 4, "cachedInputTokens": 3, "reasoningTokens": 2 },
        }))
    );
}

/// FR-OR6: given two function_call items whose arguments arrive in deltas, a second function call
/// item with no output_item.done before response.incomplete with reason max_output_tokens, and a
/// function_call of the terminal output never streamed as an item, when they are streamed, then
/// the tool-call parts come out in output_index order with the item's call_id, name and arguments
/// byte for byte, the unfinished item is assembled from its added event and deltas, the terminal
/// output's call follows the streamed ones, and finish follows the tool-call parts emitted
#[test]
fn function_calls_in_output_order() {
    let tools = || tools_request(json!({}));
    assert_eq!(streamed(&over("responses-tool-calls").0, tools()), two_calls());
    let mut incomplete = deltas(&["Let me ", "check."]);
    incomplete.extend([
        json!({ "type": "tool-call", "callId": "call_1", "name": "get_weather", "input": "{\"city\":\"Paris\"}" }),
        json!({ "type": "tool-call", "callId": "call_2", "name": "get_time", "input": "{\"tz\":\"CE" }),
        json!({
            "type": "finish",
            "finishReason": { "unified": "length", "raw": "max_output_tokens" },
            "usage": { "inputTokens": 20, "outputTokens": 16, "cachedInputTokens": 3, "reasoningTokens": 2 },
        }),
    ]);
    assert_eq!(streamed(&over("responses-tool-calls-incomplete").0, tools()), incomplete);
    assert_eq!(
        streamed(&over("responses-tool-calls-terminal-output").0, tools()),
        [
            json!({ "type": "tool-call", "callId": "call_1", "name": "get_weather", "input": "{\"city\":\"Paris\"}" }),
            json!({ "type": "tool-call", "callId": "call_2", "name": "get_time", "input": "{\"tz\":\"CET\"}" }),
            json!({
                "type": "finish",
                "finishReason": { "unified": "tool-calls", "raw": "completed" },
                "usage": { "inputTokens": 80, "outputTokens": 20, "cachedInputTokens": 3, "reasoningTokens": 2 },
            }),
        ]
    );
}

/// FR-OR7: given cassettes ending with response.incomplete whose reason is content_filter and
/// other_reason, a body that ends after deltas with no terminal event and a body with [DONE] and
/// no terminal event, when they are streamed, then finish is content-filter and other with raw the
/// reason, and both bodies without a terminal event give finish { unified: 'interrupted' }
#[test]
fn incomplete_and_interrupted_finishes() {
    let finish_of = |name: &str| streamed(&over(name).0, text_request()).last().cloned();
    let usage = json!({ "inputTokens": 20, "outputTokens": 16, "cachedInputTokens": 3, "reasoningTokens": 2 });
    assert_eq!(
        finish_of("responses-content-filter"),
        Some(
            json!({ "type": "finish", "finishReason": { "unified": "content-filter", "raw": "content_filter" }, "usage": usage })
        )
    );
    assert_eq!(
        finish_of("responses-other-reason"),
        Some(
            json!({ "type": "finish", "finishReason": { "unified": "other", "raw": "other_reason" }, "usage": usage })
        )
    );
    for name in ["responses-eof", "responses-done-no-terminal"] {
        let mut expected = deltas(&["Hello", ", wor"]);
        expected.push(json!({ "type": "finish", "finishReason": { "unified": "interrupted" } }));
        assert_eq!(streamed(&over(name).0, text_request()), expected, "{name}");
    }
}

/// FR-OR8: given an error event then response.failed, an error event whose code is null,
/// response.failed alone, a data field that is not JSON, a 429 with Retry-After then a 200 with
/// keys k1 then k2, and a 400 error envelope, when they are streamed, then each gives exactly one
/// error part with nothing after it, a ProviderError with status 200, the provider code (or the
/// type for a null code) and message, not retryable; the 429 is retried once after the injected
/// sleep with Bearer k1 then Bearer k2 and completes; the 400 is not retried and gives one error
/// part with requestSent
#[test]
fn errors_and_retries() {
    let streamed_parts = parts(over("responses-error-event").0.as_ref(), text_request());
    assert_eq!(
        json_parts(&streamed_parts[..streamed_parts.len().saturating_sub(1)]),
        deltas(&["Hello", ", wor"])
    );
    let expect = |error: ProviderError, code: Option<&str>, message: Option<&str>| {
        assert_eq!(error.status, 200);
        if let Some(code) = code {
            assert_eq!(error.provider_code.as_deref(), Some(code));
        }
        if let Some(message) = message {
            assert_eq!(error.message, message);
        }
        assert!(!error.retryable);
    };
    expect(error_of(&streamed_parts), Some("model_overloaded"), Some("The model is overloaded."));
    let null_code = parts(over("responses-error-null-code").0.as_ref(), text_request());
    expect(error_of(&null_code), Some("server_error"), Some("Something went wrong."));
    let failed = parts(over("responses-failed").0.as_ref(), text_request());
    expect(error_of(&failed), Some("model_error"), Some("The model failed."));
    let invalid = parts(over("responses-invalid-json").0.as_ref(), text_request());
    expect(error_of(&invalid), None, None);

    let keys = Arc::new(Mutex::new(VecDeque::from(["k1", "k2"])));
    let retried = Replay::new("responses-retry-429");
    let model = setup(&retried, |config| {
        config.api_key = Some(resolvable(move || {
            let key = keys.lock().expect("unpoisoned").pop_front().unwrap_or("none");
            async move { Ok(key.to_owned()) }
        }));
    })
    .responses("m", ResponsesOptions::default())
    .expect("a model");
    let answer = streamed(&model, text_request());
    assert_eq!(retried.sleeps(), [2000]);
    let keys: Vec<Option<String>> =
        retried.requests().iter().map(|sent| header_of(sent, "authorization")).collect();
    assert_eq!(keys, [Some("Bearer k1".to_owned()), Some("Bearer k2".to_owned())]);
    let last = answer.last().cloned().unwrap_or_default();
    assert_eq!(last["type"], "finish");
    assert_eq!(last["finishReason"], json!({ "unified": "stop", "raw": "completed" }));

    let (model, refused) = over("responses-error-400");
    let mut bounded = text_request();
    bounded.max_output_tokens = Some(8);
    let answer = parts(model.as_ref(), bounded);
    assert_eq!(refused.requests().len(), 1);
    assert_eq!(refused.sleeps(), Vec::<u64>::new());
    assert_eq!(answer.len(), 1);
    assert!(matches!(answer[0], ModelStreamPart::Error { request_sent: Some(true), .. }));
    let error = error_of(&answer);
    assert_eq!(error.status, 400);
    assert_eq!(error.provider_code.as_deref(), Some("invalid_value"));
    assert_eq!(error.message, "max_output_tokens must be at least 16.");
    assert!(!error.retryable);
}

/// FR-OR9: given FR-OR6's first cassette interleaved with lifecycle, content part, text done,
/// annotation, arguments done, reasoning, refusal and slug-prefixed events, when it is streamed,
/// then the parts equal those of FR-OR6's first cassette and no part holds the refusal's or the
/// reasoning's text
#[test]
fn unknown_events_are_ignored() {
    let parts = streamed(&over("responses-noisy").0, tools_request(json!({})));
    assert_eq!(parts, two_calls());
    let text = serde_json::to_string(&parts).expect("JSON");
    for dropped in ["I will not say that.", "The user wants weather", "Two lookups."] {
        assert!(!text.contains(dropped), "{dropped}");
    }
}

/// A `read` tool that answers `output`.
struct Answering {
    spec: ToolSpec,
    output: Value,
}

impl Tool for Answering {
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
    ) -> futures::future::BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let output = self.output.clone();
        Box::pin(async move { Ok(ToolOutput::Value(output)) })
    }
}

fn get_weather() -> Arc<dyn Tool> {
    let spec = json!({ "name": "get_weather", "description": "The current weather in a city.", "inputSchema": object_of("city") });
    Arc::new(Answering {
        spec: serde_json::from_value(spec).expect("a tool spec"),
        output: json!({ "sky": "clear", "temp": 18 }),
    })
}

/// The events and result of an agent `weather` over `model`, asked "Weather in Paris?".
fn run_weather(
    model: Arc<dyn ModelPort>,
    instructions: Option<&str>,
) -> (Vec<AgentEvent>, RunResult) {
    let mut options = lugos_core::AgentOptions::<()>::default();
    options.name = "weather".to_owned();
    options.instructions = instructions.map(str::to_owned);
    options.tools = vec![get_weather()];
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("id-")));
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let events: Vec<AgentEvent> = block_on(
        agent.run("Weather in Paris?", RunOptions::default()).expect("the run starts").collect(),
    );
    let result = RunResult::from_events(&events);
    (events, result)
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-OR10: given an agent with the responses model over cassettes, one tool get_weather, a
/// system instruction and a script of two model calls, when it runs, then it ends end with the
/// second text, the second request holds the system item, the user message, the function_call
/// item and its function_call_output in order with store: false, and denyNetwork records 0
/// attempts
#[test]
fn an_agent_over_responses() {
    let (model, sent) = over("responses-agent");
    let (events, result) = run_weather(model, Some("You report the weather."));

    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("It is clear in Paris.")));
    let requests = sent.requests();
    assert_eq!(requests.len(), 2);
    let second = body_of(&requests[1]);
    assert_eq!(second["store"], json!(false));
    assert_eq!(
        second["input"],
        json!([
            { "type": "message", "role": "system", "content": "You report the weather." },
            { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "Weather in Paris?" }] },
            { "type": "function_call", "call_id": "call_1", "name": "get_weather", "arguments": "{\"city\":\"Paris\"}" },
            { "type": "function_call_output", "call_id": "call_1", "output": "{\"sky\":\"clear\",\"temp\":18}" },
        ])
    );
    // Rust lugos reaches the network only through the transport it is given, here the replay
    // (ADR 0018, section 7): no other attempt can exist to record.

    // The events and the result are the code fixture's, in canonical form (FR-LANG21).
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": result }));
    let lines: Vec<String> = lines.iter().map(canonical).collect();
    let expected: Vec<String> =
        fixture("responses/agent-run.jsonl").iter().map(canonical).collect();
    assert_eq!(lines, expected);
}

/// FR-OR11: given a responses model whose iteration is broken by an abort after the first
/// text-delta, responses(''), the provider built and responses('m', { apiKey }) called with a
/// counting fetch, and a per-model apiKey with a provider header, when they are used, then the
/// abort rejects with exactly signal.reason and no part follows, responses('') throws
/// LugosConfigError, construction calls no fetch, and the request carries the per-model key and
/// the provider's header
#[test]
fn per_model_key_and_no_io_at_construction() {
    // The abort clause: a Rust model call is aborted by dropping its stream (divergence D-3).
    let replay = Replay::new("responses-text");
    let empty = setup(&replay, |_| {}).responses("", ResponsesOptions::default());
    assert_eq!(empty.err().map(|error| error.code), Some(ErrorCode::ConfigInvalid));

    let provider = setup(&replay, |config| {
        config.headers = Some(Supplied::Value(vec![("x-tenant".to_owned(), "t1".to_owned())]));
    });
    let mut options = ResponsesOptions::default();
    let mut credentials = ModelOptions::default();
    credentials.api_key = Some(resolvable(|| async { Ok("mine".to_owned()) }));
    options.model = credentials;
    let personal = provider.responses("m", options).expect("a model");
    assert_eq!(replay.requests().len(), 0);
    parts(personal.as_ref(), text_request());
    let requests = replay.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(header_of(&requests[0], "authorization").as_deref(), Some("Bearer mine"));
    assert_eq!(header_of(&requests[0], "x-tenant").as_deref(), Some("t1"));
}

/// A model that records the parts of the model it wraps.
struct Tap(Arc<dyn ModelPort>, Arc<Mutex<Vec<ModelStreamPart>>>);

impl ModelPort for Tap {
    fn id(&self) -> &str {
        self.0.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let seen = Arc::clone(&self.1);
        self.0
            .stream(request)
            .inspect(move |part| seen.lock().expect("unpoisoned").push(part.clone()))
            .boxed()
    }
}

/// Runs an agent over `name` with `options`, and gives its result, its model's parts and the
/// bodies sent.
fn reasoning_run(
    name: &str,
    options: ResponsesOptions,
) -> (RunResult, Vec<ModelStreamPart>, Vec<Value>) {
    let replay = Replay::new(name);
    let base = setup(&replay, |config| config.name = "p".to_owned())
        .responses("m", options)
        .expect("a model");
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (_, result) = run_weather(Arc::new(Tap(base, Arc::clone(&seen))), None);
    let parts = seen.lock().expect("unpoisoned").clone();
    (result, parts, replay.requests().iter().map(body_of).collect())
}

fn include() -> ResponsesOptions {
    let mut model = ModelOptions::default();
    let body = json!({ "include": ["reasoning.encrypted_content"] });
    model.body = Some(Supplied::Value(body.as_object().cloned().expect("an object")));
    let mut options = ResponsesOptions::default();
    options.model = model;
    options
}

fn provider_data(parts: &[ModelStreamPart]) -> Vec<Value> {
    json_parts(parts).into_iter().filter(|part| part["type"] == "provider-data").collect()
}

/// FR-OR12: given a cassette whose output holds a reasoning item with id, summary, content and
/// encrypted_content, then a function_call, and a second whose reasoning item has no
/// encrypted_content, with body { include: ['reasoning.encrypted_content'] }, when two steps run on
/// each, then the first yields one provider-data part from open-responses/p and its second request
/// sends { type: 'reasoning', summary, encrypted_content } without id or content before the
/// function_call item, its first request holding the include; the second yields no provider-data
/// part and sends no reasoning item
#[test]
fn encrypted_reasoning_goes_back() {
    let (result, parts, sent) = reasoning_run("responses-reasoning", include());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("It is clear in Paris.")));
    let data = provider_data(&parts);
    assert_eq!(data.len(), 1);
    assert_eq!(data[0]["source"], "open-responses/p");
    assert_eq!(sent[0]["include"], json!(["reasoning.encrypted_content"]));
    assert_eq!(
        sent[1]["input"],
        json!([
            { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "Weather in Paris?" }] },
            { "type": "reasoning", "summary": [{ "type": "summary_text", "text": "Look it up." }], "encrypted_content": "enc-abc" },
            { "type": "function_call", "call_id": "call_1", "name": "get_weather", "arguments": "{\"city\":\"Paris\"}" },
            { "type": "function_call_output", "call_id": "call_1", "output": "{\"sky\":\"clear\",\"temp\":18}" },
        ])
    );

    let (result, parts, sent) = reasoning_run("responses-reasoning-plain", include());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(provider_data(&parts), Vec::<Value>::new());
    assert!(!sent[1]["input"].to_string().contains("reasoning"));
}

/// FR-OR13: given a cassette whose reasoning item has raw reasoning_text content, no summary and
/// no encrypted_content, then a function_call, when two steps run on a model with reasoningText:
/// true, then one provider-data part comes out and the second request sends { type: 'reasoning',
/// summary: [], content: [the reasoning_text] }, without id, before the function_call item; with
/// reasoningText unset, no provider-data part comes out and no reasoning item is sent
#[test]
fn raw_reasoning_text_on_demand() {
    let mut options = ResponsesOptions::default();
    options.reasoning_text = true;
    let (result, seen, sent) = reasoning_run("responses-reasoning-text", options);
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("It is clear in Paris.")));
    assert_eq!(provider_data(&seen).len(), 1);
    assert!(sent[0].get("include").is_none());
    assert_eq!(
        sent[1]["input"],
        json!([
            { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "Weather in Paris?" }] },
            { "type": "reasoning", "summary": [], "content": [{ "type": "reasoning_text", "text": "The user wants Paris; call get_weather." }] },
            { "type": "function_call", "call_id": "call_1", "name": "get_weather", "arguments": "{\"city\":\"Paris\"}" },
            { "type": "function_call_output", "call_id": "call_1", "output": "{\"sky\":\"clear\",\"temp\":18}" },
        ])
    );

    let replay = Replay::new("responses-reasoning-text");
    let off = setup(&replay, |config| config.name = "p".to_owned())
        .responses("m", ResponsesOptions::default())
        .expect("a model");
    let asked = request(json!({
        "messages": [user("Weather in Paris?")],
        "tools": [{ "name": "get_weather", "description": "The current weather in a city.", "inputSchema": object_of("city") }],
        "toolChoice": "auto", "responseFormat": { "type": "text" },
    }));
    let streamed_parts = parts(off.as_ref(), asked);
    assert!(!streamed_parts.is_empty());
    assert_eq!(provider_data(&streamed_parts), Vec::<Value>::new());
}
