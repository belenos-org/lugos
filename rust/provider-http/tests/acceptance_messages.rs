// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/acceptance/messages.test.ts
//!
//! FR-MSG1 to FR-MSG8, FR-PD3's Messages half and FR-ID2's Messages case (ADR 0012, sections 1, 3
//! and 4): the Messages model over the reference's hand-written cassettes in the Messages API wire
//! format, version 2026-10-21, read in place, and over a recording transport. A `max_tokens` that
//! is not an integer does not type-check in Rust (`u64`), so FR-MSG3 checks the missing and the
//! zero value. The reference's `denyNetwork` scope in FR-MSG4 has no Rust counterpart: Rust lugos
//! reaches the network only through the caller's transport, here the replaying one.

mod support;

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::stream::BoxStream;
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Effect, ErrorCode, Message, ModelPort,
    ModelRequest, ModelStreamPart, RunOptions, RunResult, Tool, ToolContext, ToolOutput, ToolSpec,
    define_agent,
};
use lugos_provider_http::{
    BodyOption, HttpRequest, HttpResponse, HttpTransport, JsonObject, MessagesOptions, Supplied,
    resolvable,
};
use lugos_testing::{
    canonical, fixed_clock, model_port_contract, model_port_scenarios, sequential_ids,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Replay, ask, body_of, header_of, json_parts, parts, provider_error, provider_with};

const STREAM: &str = concat!(
    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":3}}}\n\n",
    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":1}}\n\n",
    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
);

/// A transport that answers every request with an empty Messages stream and keeps what was sent.
#[derive(Clone, Default)]
struct Recording(Arc<Mutex<Vec<HttpRequest>>>);

impl Recording {
    fn sent(&self) -> Vec<HttpRequest> {
        self.0.lock().expect("unpoisoned").clone()
    }
}

impl HttpTransport for Recording {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        self.0.lock().expect("unpoisoned").push(request);
        async {
            let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
            Ok(support::response_of(200, headers, vec![STREAM.as_bytes().to_vec()]))
        }
        .boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

/// The options `{ maxTokens: 512 }`, with `body` when given.
fn options(body: Option<BodyOption>) -> MessagesOptions {
    let mut options = MessagesOptions::default();
    options.max_tokens = 512;
    options.model.body = body;
    options
}

/// The provider `p` with the key `test-key` and `headers`, over `transport`.
fn provider(
    transport: Arc<dyn HttpTransport>,
    headers: &[(&str, &str)],
) -> lugos_provider_http::HttpProvider {
    let headers: Vec<(String, String)> =
        headers.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
    provider_with(transport, move |config| {
        config.name = "p".to_owned();
        config.api_key = Some(resolvable(|| async { Ok("test-key".to_owned()) }));
        if !headers.is_empty() {
            config.headers = Some(Supplied::Value(headers));
        }
    })
}

/// The `messages('m', { maxTokens: 512 })` model over the cassettes `name`, and its transport.
fn over(name: &str) -> (Arc<dyn ModelPort>, Replay) {
    let replay = Replay::new(name);
    let model = provider(Arc::new(replay.clone()), &[]).messages("m", options(None));
    (model.expect("a model"), replay)
}

fn hello() -> ModelRequest {
    ask("Say hello.")
}

fn object(value: Value) -> JsonObject {
    value.as_object().cloned().expect("an object")
}

fn message(value: Value) -> Message {
    serde_json::from_value(value).expect("a message")
}

/// The last part, in its JSON form.
fn last(parts: &[ModelStreamPart]) -> Value {
    json_parts(parts).pop().unwrap_or(Value::Null)
}

/// A port the contract can make: the model a provider returns.
struct Port(Arc<dyn ModelPort>);

impl ModelPort for Port {
    fn id(&self) -> &str {
        self.0.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        self.0.stream(request)
    }
}

/// FR-MSG1: given messages('m', { maxTokens: 512 }) over Messages cassettes written for the
/// contract scenarios, the tool-call one holding a thinking block before its tool_use, when the
/// contract case "${name}" runs, then it passes
#[test]
fn contract_cases_pass() {
    let cases = model_port_contract(|scenario| {
        let replay = Replay::new(&format!("messages-contract/{}", scenario.name.replace(' ', "-")));
        Port(provider(Arc::new(replay), &[]).messages("m", options(None)).expect("a model"))
    });
    assert!(!cases.is_empty());
    for case in &cases {
        assert_eq!(block_on(case.run()), Ok(()), "{}", case.name);
    }
}

/// FR-MSG1: the model's id is p:m, and the tool-call cassette yields its thinking block as
/// provider data
#[test]
fn thinking_block_as_provider_data() {
    let (model, _) = over("messages-contract/tool-call-reply");
    assert_eq!(model.id(), "p:m");
    let scenario = model_port_scenarios()
        .into_iter()
        .find(|each| each.name == "tool-call reply")
        .expect("a tool-call scenario");
    let parts = json_parts(&parts(model.as_ref(), scenario.request));
    let types: Vec<&Value> = parts.iter().map(|part| &part["type"]).collect();
    assert_eq!(types, ["provider-data", "tool-call", "finish"]);
    assert_eq!(
        parts[0],
        json!({
            "type": "provider-data",
            "source": "messages/p",
            "data": {
                "item": { "type": "thinking", "thinking": "The user wants Paris.", "signature": "sig-0" },
                "text": false,
                "calls": 0,
            },
        })
    );
}

/// FR-MSG2: given two system messages, user text, an assistant tool call, tool results with one
/// failure, a named tool choice, a JSON response format, maxOutputTokens 100, temperature 0.2 and
/// seed 7, when the body is built, then system holds both texts in order, the results are
/// tool_result blocks in a user message with is_error on the failure, tool_choice is { type:
/// 'tool', name }, output_config.format holds the schema, max_tokens is 100, no temperature or
/// seed, and anthropic-version 2026-10-21 and Bearer test-key are sent, the version even when the
/// caller's headers set another
#[test]
fn request_body() {
    let recording = Recording::default();
    let schema = json!({ "type": "object", "properties": { "sky": { "type": "string" } } });
    let model = provider(Arc::new(recording.clone()), &[("anthropic-version", "2020-01-01")])
        .messages("m", options(None))
        .expect("a model");
    let request: ModelRequest = serde_json::from_value(json!({
        "messages": [
            { "role": "system", "content": "First." },
            { "role": "system", "content": "Second." },
            { "role": "user", "content": [{ "type": "text", "text": "Weather?" }] },
            {
                "role": "assistant",
                "content": [
                    { "type": "tool-call", "callId": "toolu_1", "name": "get_weather", "input": "not json" },
                ],
            },
            {
                "role": "tool",
                "content": [
                    { "type": "tool-result", "callId": "toolu_1", "name": "get_weather", "kind": "value", "output": "sunny" },
                    {
                        "type": "tool-result",
                        "callId": "toolu_2",
                        "name": "get_time",
                        "kind": "error",
                        "output": { "code": "tool_failed", "message": "down" },
                    },
                ],
            },
        ],
        "tools": [{ "name": "get_weather", "description": "Weather.", "inputSchema": { "type": "object" } }],
        "toolChoice": { "type": "tool", "name": "get_weather" },
        "responseFormat": { "type": "json", "schema": schema },
        "maxOutputTokens": 100,
        "temperature": 0.2,
        "seed": 7,
    }))
    .expect("a request");
    parts(model.as_ref(), request);
    let sent = recording.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(
        body_of(&sent[0]),
        json!({
            "model": "m",
            "system": [
                { "type": "text", "text": "First." },
                { "type": "text", "text": "Second." },
            ],
            "messages": [
                { "role": "user", "content": [{ "type": "text", "text": "Weather?" }] },
                {
                    "role": "assistant",
                    "content": [{ "type": "tool_use", "id": "toolu_1", "name": "get_weather", "input": {} }],
                },
                {
                    "role": "user",
                    "content": [
                        { "type": "tool_result", "tool_use_id": "toolu_1", "content": "sunny" },
                        {
                            "type": "tool_result",
                            "tool_use_id": "toolu_2",
                            "content": "{\"code\":\"tool_failed\",\"message\":\"down\"}",
                            "is_error": true,
                        },
                    ],
                },
            ],
            "tools": [{ "name": "get_weather", "description": "Weather.", "input_schema": { "type": "object" } }],
            "tool_choice": { "type": "tool", "name": "get_weather" },
            "output_config": { "format": { "type": "json_schema", "schema": schema } },
            "max_tokens": 100,
            "stream": true,
        })
    );
    assert_eq!(header_of(&sent[0], "anthropic-version").as_deref(), Some("2026-10-21"));
    assert_eq!(header_of(&sent[0], "authorization").as_deref(), Some("Bearer test-key"));
}

/// FR-MSG3: given messages('m', {}) and messages('m', { maxTokens: 0.5 }), when the model is
/// built, then each throws LugosConfigError
#[test]
fn max_tokens_is_required() {
    let p = provider(Arc::new(Recording::default()), &[]);
    let error = p.messages("m", MessagesOptions::default()).err().expect("no maxTokens refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    let mut zero = MessagesOptions::default();
    zero.max_tokens = 0;
    let error = p.messages("m", zero).err().expect("maxTokens 0 refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
}

/// A read tool that returns `output`.
struct Returning {
    spec: ToolSpec,
    output: Value,
}

impl Tool for Returning {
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
        async move { Ok(ToolOutput::Value(output)) }.boxed()
    }
}

/// A model that keeps every part its base model streams.
struct Keeping(Arc<dyn ModelPort>, Arc<Mutex<Vec<ModelStreamPart>>>);

impl ModelPort for Keeping {
    fn id(&self) -> &str {
        self.0.id()
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let kept = Arc::clone(&self.1);
        self.0
            .stream(request)
            .inspect(move |part| kept.lock().expect("unpoisoned").push(part.clone()))
            .boxed()
    }
}

fn fixture(name: &str) -> Vec<Value> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    text.lines().skip(1).map(|line| serde_json::from_str(line).expect("JSON")).collect()
}

/// FR-MSG4: given a reply with a thinking block, a text block, a redacted_thinking block, a
/// tool_use whose partial_json comes in three deltas, a thinking block and a tool_use with no
/// delta, when the stream is read and a second step runs, then it yields three provider-data
/// parts, a text-delta per delta and two tool-call parts, the second with input {}, and the second
/// request sends the blocks back in their order, each thinking block unchanged
#[test]
fn thinking_blocks_across_a_tool_loop() {
    let replay = Replay::new("messages-blocks");
    let base = provider(Arc::new(replay.clone()), &[]).messages("m", options(None));
    let kept = Arc::new(Mutex::new(Vec::new()));
    let model = Arc::new(Keeping(base.expect("a model"), Arc::clone(&kept)));
    let tool = |name: &str, key: &str, output: Value| -> Arc<dyn Tool> {
        let description = if name == "get_weather" {
            "The current weather in a city."
        } else {
            "The current time in a time zone."
        };
        let schema = json!({
            "type": "object",
            "properties": { key: { "type": "string" } },
            "required": [key],
        });
        let spec = ToolSpec {
            name: name.to_owned(),
            description: description.to_owned(),
            input_schema: object(schema),
        };
        Arc::new(Returning { spec, output })
    };
    let mut settings = AgentOptions::default();
    settings.name = "weather".to_owned();
    settings.instructions = Some("You report the weather.".to_owned());
    settings.tools = vec![
        tool("get_weather", "city", json!({ "sky": "clear" })),
        tool("get_time", "tz", json!({ "time": "12:00" })),
    ];
    settings.clock = Some(Arc::new(fixed_clock(0, 0)));
    settings.ids = Some(Arc::new(sequential_ids("id-")));
    let agent = define_agent(model, Budget::new(3), settings).expect("a valid agent");
    let run = agent.run("Weather and time in Paris?", RunOptions::default()).expect("a run");
    let events: Vec<AgentEvent> = block_on(run.collect());
    let result = RunResult::from_events(&events);
    assert_eq!(result.output, Some(json!("Clear, 12:00.")));

    let kept = kept.lock().expect("unpoisoned").clone();
    let end = kept.iter().position(|part| matches!(part, ModelStreamPart::Finish { .. }));
    let first = json_parts(&kept[..=end.expect("a finish part")]);
    let of = |kind: &str| -> Vec<Value> {
        first.iter().filter(|part| part["type"] == kind).cloned().collect()
    };
    assert_eq!(of("provider-data").len(), 3);
    assert_eq!(
        of("text-delta"),
        [
            json!({ "type": "text-delta", "delta": "Check" }),
            json!({ "type": "text-delta", "delta": "ing." })
        ]
    );
    assert_eq!(
        of("tool-call"),
        [
            json!({ "type": "tool-call", "callId": "toolu_1", "name": "get_weather", "input": "{\"city\": \"Paris\"}" }),
            json!({ "type": "tool-call", "callId": "toolu_2", "name": "get_time", "input": "{}" }),
        ]
    );
    // The cassette holds the second request exactly: it matched, so the order was kept.
    assert_eq!(replay.requests().len(), 2);

    // The run's events and result are the code fixture's, in canonical form (FR-LANG21).
    let mut lines: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    lines.push(json!({ "result": result }));
    assert_eq!(
        lines.iter().map(canonical).collect::<Vec<_>>(),
        fixture("messages/blocks-two-steps.jsonl").iter().map(canonical).collect::<Vec<_>>()
    );
}

/// FR-MSG5: given cassettes ending with end_turn, stop_sequence, tool_use, max_tokens,
/// model_context_window_exceeded, refusal and pause_turn, and one cut before message_stop, when
/// each is read, then the finish reasons are stop, stop, tool-calls, length, length,
/// content-filter, interrupted with raw pause_turn, and interrupted
#[test]
fn stop_reasons() {
    let cases = [
        ("end_turn", json!({ "unified": "stop", "raw": "end_turn" })),
        ("stop_sequence", json!({ "unified": "stop", "raw": "stop_sequence" })),
        ("tool_use", json!({ "unified": "tool-calls", "raw": "tool_use" })),
        ("max_tokens", json!({ "unified": "length", "raw": "max_tokens" })),
        (
            "model_context_window_exceeded",
            json!({ "unified": "length", "raw": "model_context_window_exceeded" }),
        ),
        ("refusal", json!({ "unified": "content-filter", "raw": "refusal" })),
        ("pause_turn", json!({ "unified": "interrupted", "raw": "pause_turn" })),
        ("cut", json!({ "unified": "interrupted" })),
    ];
    for (name, finish_reason) in cases {
        let (model, _) = over(&format!("messages-stop/{name}"));
        let last = last(&parts(model.as_ref(), hello()));
        assert_eq!(last["type"], "finish", "{name}");
        assert_eq!(last["finishReason"], finish_reason, "{name}");
    }
}

/// FR-MSG6: given message_start with input 10, cache creation 20 and cache read 30 and two
/// message_delta events with output 5 then 12, and a second cassette whose cache counts are null,
/// when each is read, then usage is { inputTokens: 60, outputTokens: 12, cachedInputTokens: 30,
/// cacheWriteInputTokens: 20 }, then inputTokens 10 with no cache key
#[test]
fn usage() {
    let (cached, _) = over("messages-usage/cached");
    assert_eq!(
        last(&parts(cached.as_ref(), hello()))["usage"],
        json!({ "inputTokens": 60, "outputTokens": 12, "cachedInputTokens": 30, "cacheWriteInputTokens": 20 })
    );
    let (nulls, _) = over("messages-usage/null");
    let usage = last(&parts(nulls.as_ref(), hello()))["usage"].clone();
    assert_eq!(usage["inputTokens"], 10);
    assert_eq!(usage["outputTokens"], 12);
    assert!(usage.get("cachedInputTokens").is_none(), "{usage}");
    assert!(usage.get("cacheWriteInputTokens").is_none(), "{usage}");
}

/// FR-RES5: given the cassettes of FR-MSG6 and a Messages stream whose last message_delta carries
/// output_tokens 19 and output_tokens_details { thinking_tokens: 7 }, when each stream is read,
/// then usage is { inputTokens: 60, outputTokens: 12, cachedInputTokens: 30,
/// cacheWriteInputTokens: 20 }, then inputTokens 10 with no cache key, then outputTokens 19 with
/// reasoningTokens 7
#[test]
fn usage_details() {
    let usage_of = |name: &str| {
        let (model, _) = over(name);
        last(&parts(model.as_ref(), hello()))["usage"].clone()
    };
    assert_eq!(
        usage_of("messages-usage/cached"),
        json!({ "inputTokens": 60, "outputTokens": 12, "cachedInputTokens": 30, "cacheWriteInputTokens": 20 })
    );
    assert_eq!(usage_of("messages-usage/null"), json!({ "inputTokens": 10, "outputTokens": 12 }));
    let thinking = usage_of("messages-usage/thinking");
    assert_eq!(thinking["outputTokens"], 19);
    assert_eq!(thinking["reasoningTokens"], 7);
}

/// FR-MSG7: given ping, a citations_delta, an unknown event type, then an error event, when the
/// stream is read, then the unknown events give no part and the error event gives one error part,
/// last
#[test]
fn ignored_events_and_errors() {
    let (model, _) = over("messages-noisy");
    let parts = parts(model.as_ref(), hello());
    let types: Vec<Value> = json_parts(&parts).iter().map(|part| part["type"].clone()).collect();
    assert_eq!(types, ["text-delta", "error"]);
    let error = provider_error(&parts[1]);
    assert_eq!(error.provider_code.as_deref(), Some("overloaded_error"));
    assert_eq!(error.message, "Overloaded");
}

/// FR-PD3: given an assistant message with provider data from open-responses/p, messages/p and
/// other/p, then text and a tool call, when the Messages model of provider p builds its body, then
/// it holds only the messages/p block, then the text and the tool call, and no well-formed block
/// from messages/q or other/p
#[test]
fn only_own_provider_data_goes_back() {
    let recording = Recording::default();
    let thinking = json!({ "type": "thinking", "thinking": "Look it up.", "signature": "sig-9" });
    let with_signature = |signature: &str| {
        let mut item = thinking.clone();
        item["signature"] = json!(signature);
        item
    };
    let (sig_q, sig_other) = (with_signature("sig-q"), with_signature("sig-other"));
    let mut request = hello();
    request.messages = vec![
        message(json!({ "role": "user", "content": [{ "type": "text", "text": "Weather?" }] })),
        message(json!({
            "role": "assistant",
            "content": [
                {
                    "type": "provider-data",
                    "source": "open-responses/p",
                    "data": {
                        "item": { "type": "reasoning", "summary": [], "encrypted_content": "enc-1" },
                        "text": false,
                        "calls": 0,
                    },
                },
                { "type": "provider-data", "source": "messages/p", "data": { "item": thinking, "text": false, "calls": 0 } },
                { "type": "provider-data", "source": "other/p", "data": { "secret": "x" } },
                { "type": "provider-data", "source": "messages/q", "data": { "item": sig_q, "text": false, "calls": 0 } },
                { "type": "provider-data", "source": "other/p", "data": { "item": sig_other, "text": false, "calls": 0 } },
                { "type": "text", "text": "Checking." },
                { "type": "tool-call", "callId": "toolu_1", "name": "get_weather", "input": "{\"city\":\"Paris\"}" },
            ],
        })),
    ]
    .into();
    let model =
        provider(Arc::new(recording.clone()), &[]).messages("m", options(None)).expect("a model");
    parts(model.as_ref(), request);
    let sent = recording.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(
        body_of(&sent[0])["messages"][1],
        json!({
            "role": "assistant",
            "content": [
                thinking,
                { "type": "text", "text": "Checking." },
                { "type": "tool_use", "id": "toolu_1", "name": "get_weather", "input": { "city": "Paris" } },
            ],
        })
    );
}

/// FR-ID2: given a Messages model whose body callback returns { top_k: 5 }, when it makes a model
/// call, then it ends with one error part carrying a LugosConfigError naming top_k, requestSent
/// false, and nothing is sent
#[test]
fn reserved_field_from_a_body_callback() {
    let recording = Recording::default();
    let body = Supplied::Resolve(resolvable(|| async { Ok(object(json!({ "top_k": 5 }))) }));
    let model = provider(Arc::new(recording.clone()), &[])
        .messages("m", options(Some(body)))
        .expect("a model");
    let parts = json_parts(&parts(model.as_ref(), hello()));
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0]["type"], "error");
    assert_eq!(parts[0]["requestSent"], false);
    assert_eq!(parts[0]["error"]["name"], "LugosConfigError");
    assert_eq!(parts[0]["error"]["code"], "config_invalid");
    let message = parts[0]["error"]["message"].as_str().unwrap_or_default().to_owned();
    assert!(message.contains("top_k"), "{message}");
    assert!(recording.sent().is_empty());
    let system = Supplied::Value(object(json!({ "system": "x" })));
    let error = provider(Arc::new(recording), &[])
        .messages("m", options(Some(system)))
        .err()
        .expect("a reserved field refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert!(error.message.contains("system"), "{}", error.message);
}

/// FR-MSG8: given body { output_config: { effort: 'high' } }, a model call with a JSON response
/// format and one without, a static body setting output_config.format, and a body callback
/// returning it, when the model is built and called, then the first request's output_config holds
/// the effort and lugos's format, the second only the effort, the static body throws
/// LugosConfigError naming output_config.format, and the callback ends the model call with an
/// error part carrying a LugosConfigError
#[test]
fn output_config_through_body() {
    let recording = Recording::default();
    let schema = json!({ "type": "object", "properties": { "sky": { "type": "string" } } });
    let effort = Supplied::Value(object(json!({ "output_config": { "effort": "high" } })));
    let model = provider(Arc::new(recording.clone()), &[])
        .messages("m", options(Some(effort)))
        .expect("a model");
    let mut json_format = hello();
    json_format.response_format =
        serde_json::from_value(json!({ "type": "json", "schema": schema })).expect("a format");
    parts(model.as_ref(), json_format);
    parts(model.as_ref(), hello());
    let sent = recording.sent();
    assert_eq!(sent.len(), 2);
    assert_eq!(
        body_of(&sent[0])["output_config"],
        json!({ "effort": "high", "format": { "type": "json_schema", "schema": schema } })
    );
    assert_eq!(body_of(&sent[1])["output_config"], json!({ "effort": "high" }));

    let format =
        json!({ "output_config": { "format": { "type": "json_schema", "schema": schema } } });
    let error = provider(Arc::new(recording.clone()), &[])
        .messages("m", options(Some(Supplied::Value(object(format.clone())))))
        .err()
        .expect("a static format refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert!(error.message.contains("output_config.format"), "{}", error.message);
    let late = Supplied::Resolve(resolvable(move || {
        let format = format.clone();
        async move { Ok(object(format)) }
    }));
    let model =
        provider(Arc::new(recording), &[]).messages("m", options(Some(late))).expect("a model");
    let last = last(&parts(model.as_ref(), hello()));
    assert_eq!(last["type"], "error");
    assert_eq!(last["error"]["name"], "LugosConfigError");
    let message = last["error"]["message"].as_str().unwrap_or_default().to_owned();
    assert!(message.contains("output_config.format"), "{message}");
}

/// FR-MSG8: given a static body whose output_config is null, a string or an array, and a body
/// callback returning output_config null, when the model is built and called with a JSON response
/// format, then each static body throws LugosConfigError naming output_config.format, and the
/// callback ends the model call with an error part carrying one, nothing sent
#[test]
fn a_non_object_output_config() {
    let recording = Recording::default();
    for value in [Value::Null, json!("x"), json!([])] {
        let body = Supplied::Value(object(json!({ "output_config": value })));
        let error = provider(Arc::new(recording.clone()), &[])
            .messages("m", options(Some(body)))
            .err()
            .expect("a non-object output_config refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
        assert!(error.message.contains("output_config.format"), "{value}: {}", error.message);
    }
    let schema = json!({ "type": "object", "properties": { "sky": { "type": "string" } } });
    let late =
        Supplied::Resolve(resolvable(|| async { Ok(object(json!({ "output_config": null }))) }));
    let model = provider(Arc::new(recording.clone()), &[])
        .messages("m", options(Some(late)))
        .expect("a model");
    let mut request = hello();
    request.response_format =
        serde_json::from_value(json!({ "type": "json", "schema": schema })).expect("a format");
    let last = last(&parts(model.as_ref(), request));
    assert_eq!(last["error"]["name"], "LugosConfigError");
    let message = last["error"]["message"].as_str().unwrap_or_default().to_owned();
    assert!(message.contains("output_config.format"), "{message}");
    assert!(recording.sent().is_empty());
}
