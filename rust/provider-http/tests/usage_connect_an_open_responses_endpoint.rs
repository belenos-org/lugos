// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/connect-an-open-responses-endpoint.test.ts
//!
//! User task: run an agent on an Open Responses endpoint (`POST /responses`), keeping the model's
//! reasoning across a tool loop. `provider.responses(model_id, …)` is stateless: each model call
//! sends the whole history with `store: false`. A reasoning item comes back as provider data and
//! is sent at the next model call, in its place.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    AgentOptions, BoxError, Budget, Effect, Message, ModelPort, ModelRequest, ModelStreamPart,
    NamedTool, ResponseFormat, RunOptions, StopReason, Tool, ToolChoice, ToolContext, ToolOutput,
    ToolSpec, define_agent,
};
use lugos_provider_http::{
    HttpRequest, HttpResponse, HttpTransport, JsonObject, ProviderError, ResponsesOptions, Supplied,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Answer, ask, body_of, json_parts, parts, provider_with, reply, response_of};

const BASE_URL: &str = "https://inference.example.com/v1";

/// How an endpoint answers a request, given its index among the requests sent.
type Answering = dyn Fn(&HttpRequest, usize) -> Answer + Send + Sync;

/// An endpoint that answers through `answer` and records the requests and the waits.
#[derive(Clone)]
struct Endpoint {
    log: Arc<Mutex<(Vec<HttpRequest>, Vec<u64>)>>,
    answer: Arc<Answering>,
}

impl Endpoint {
    fn new(answer: impl Fn(&HttpRequest, usize) -> Answer + Send + Sync + 'static) -> Self {
        Self { log: Arc::default(), answer: Arc::new(answer) }
    }

    fn requests(&self) -> Vec<HttpRequest> {
        self.log.lock().expect("unpoisoned").0.clone()
    }

    #[allow(dead_code)]
    fn sleeps(&self) -> Vec<u64> {
        self.log.lock().expect("unpoisoned").1.clone()
    }
}

impl HttpTransport for Endpoint {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let index = {
            let mut log = self.log.lock().expect("unpoisoned");
            log.0.push(request.clone());
            log.0.len() - 1
        };
        let answer = (self.answer)(&request, index);
        async move {
            match answer {
                Answer::Reply { status, headers, chunks } => {
                    Ok(response_of(status, headers, chunks))
                }
                Answer::Fail(message) => Err(message.into()),
            }
        }
        .boxed()
    }

    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        self.log.lock().expect("unpoisoned").1.push(ms);
        async {}.boxed()
    }
}

/// A 200 streaming `events` as server-sent events.
#[allow(dead_code)]
fn sse(events: &[Value]) -> Answer {
    let body: String =
        events.iter().map(|event| ["data: ", &event.to_string(), "\n\n"].concat()).collect();
    reply(200, &[("content-type", "text/event-stream")], &body)
}

/// The object of a JSON value.
#[allow(dead_code)]
fn object(value: Value) -> JsonObject {
    value.as_object().cloned().expect("an object")
}

fn added(index: u64, item: Value) -> Value {
    json!({ "type": "response.output_item.added", "output_index": index, "item": item })
}

fn done(index: u64, item: Value) -> Value {
    json!({ "type": "response.output_item.done", "output_index": index, "item": item })
}

fn arguments_delta(index: u64, delta: &str) -> Value {
    json!({ "type": "response.function_call_arguments.delta", "item_id": "", "output_index": index, "delta": delta })
}

fn call(call_id: &str, name: &str, arguments: &str) -> Value {
    json!({ "type": "function_call", "id": "", "call_id": call_id, "name": name, "arguments": arguments })
}

fn completed(usage: Option<Value>, output: Vec<Value>) -> Value {
    let mut response = json!({ "status": "completed", "output": output });
    if let Some(usage) = usage {
        response["usage"] = usage;
    }
    json!({ "type": "response.completed", "response": response })
}

/// A responses model of the provider `p` whose endpoint streams `events`, and the endpoint.
fn model_streaming(
    events: Vec<Value>,
    options: ResponsesOptions,
) -> (Arc<dyn ModelPort>, Endpoint) {
    let endpoint = Endpoint::new(move |_, _| sse(&events));
    let provider = provider_with(Arc::new(endpoint.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        config.name = "p".to_owned();
    });
    (provider.responses("m", options).expect("a model"), endpoint)
}

fn bodies(endpoint: &Endpoint) -> Vec<Value> {
    endpoint.requests().iter().map(body_of).collect()
}

fn message(value: Value) -> Message {
    serde_json::from_value(value).expect("a message")
}

/// A read tool named `name` that returns `output`.
struct Fixed {
    name: String,
    output: Value,
}

impl Tool for Fixed {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: self.name.clone(),
            description: format!("The {} in a place.", self.name),
            input_schema: object(json!({ "type": "object" })),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _input: Value,
        _ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok(ToolOutput::Value(self.output.clone()))).boxed()
    }
}

/// given an agent with two tools and a server that reasons between two function calls, when the
/// agent runs, then the reasoning item goes back in its place without its id, the tool results go
/// as function_call_output items, and every request is stateless
#[test]
fn reasoning_goes_back_in_its_place() {
    let reasoning = json!({
        "type": "reasoning",
        "id": "rs_1",
        "summary": [{ "type": "summary_text", "text": "Then the time." }],
        "content": [{ "type": "reasoning_text", "text": "Raw thoughts." }],
        "encrypted_content": "enc-1",
    });
    let first = reasoning.clone();
    let endpoint = Endpoint::new(move |_, index| {
        if index == 0 {
            return sse(&[
                added(0, call("c1", "weather", "")),
                arguments_delta(0, "{\"city\":"),
                arguments_delta(0, "\"Paris\"}"),
                done(1, first.clone()),
                done(2, call("c2", "time", "{\"tz\":\"CET\"}")),
                completed(Some(json!({ "input_tokens": 40, "output_tokens": 30 })), vec![]),
            ]);
        }
        sse(&[
            added(
                0,
                json!({ "type": "message", "id": "msg_1", "role": "assistant", "content": [] }),
            ),
            json!({ "type": "response.output_text.delta", "output_index": 0, "delta": "Clear, " }),
            json!({ "type": "response.output_text.delta", "output_index": 0, "delta": "12:00." }),
            completed(Some(json!({ "input_tokens": 70, "output_tokens": 6 })), vec![]),
        ])
    });
    let provider = provider_with(Arc::new(endpoint.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        config.name = "p".to_owned();
        // Servers send encrypted reasoning only when asked.
        config.body =
            Some(Supplied::Value(object(json!({ "include": ["reasoning.encrypted_content"] }))));
    });
    let mut options = AgentOptions::<()>::default();
    options.name = "weather".to_owned();
    options.instructions = Some("You report the weather.".to_owned());
    options.tools = vec![
        Arc::new(Fixed { name: "weather".to_owned(), output: json!({ "sky": "clear" }) }),
        Arc::new(Fixed { name: "time".to_owned(), output: json!({ "time": "12:00" }) }),
    ];
    let model = provider.responses("m", ResponsesOptions::default()).expect("a model");
    let agent = define_agent(model, Budget::new(3), options).expect("an agent");

    let run =
        agent.run("Weather and time in Paris?", RunOptions::default()).expect("the run starts");
    let result = block_on(run.result());

    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("Clear, 12:00.")));
    assert_eq!((result.usage.input_tokens, result.usage.output_tokens), (110, 36));
    let sent = bodies(&endpoint);
    let system =
        json!({ "type": "message", "role": "system", "content": "You report the weather." });
    let user = json!({
        "type": "message",
        "role": "user",
        "content": [{ "type": "input_text", "text": "Weather and time in Paris?" }],
    });
    assert_eq!(
        sent.first(),
        Some(&json!({
            "model": "m",
            "input": [system, user],
            "tools": [
                {
                    "type": "function",
                    "name": "weather",
                    "description": "The weather in a place.",
                    "parameters": { "type": "object" },
                    "strict": false,
                },
                {
                    "type": "function",
                    "name": "time",
                    "description": "The time in a place.",
                    "parameters": { "type": "object" },
                    "strict": false,
                },
            ],
            "tool_choice": "auto",
            "include": ["reasoning.encrypted_content"],
            "stream": true,
            "store": false,
        }))
    );
    assert_eq!(
        sent[1]["input"],
        json!([
            system,
            user,
            { "type": "function_call", "call_id": "c1", "name": "weather", "arguments": "{\"city\":\"Paris\"}" },
            { "type": "reasoning", "summary": reasoning["summary"], "encrypted_content": "enc-1" },
            { "type": "function_call", "call_id": "c2", "name": "time", "arguments": "{\"tz\":\"CET\"}" },
            { "type": "function_call_output", "call_id": "c1", "output": "{\"sky\":\"clear\"}" },
            { "type": "function_call_output", "call_id": "c2", "output": "{\"time\":\"12:00\"}" },
        ])
    );
}

/// given a JSON response format, a named tool choice, an output token limit, a temperature and a
/// seed, when a request is sent, then they map to text.format, a named function,
/// max_output_tokens and temperature, and the seed is not sent
#[test]
fn request_options_map() {
    let (model, endpoint) =
        model_streaming(vec![completed(None, vec![])], ResponsesOptions::default());
    let schema = object(json!({ "type": "object" }));
    let mut request = ask("Hi");
    request.tools = vec![ToolSpec {
        name: "f".to_owned(),
        description: "d".to_owned(),
        input_schema: schema.clone(),
    }];
    request.tool_choice = ToolChoice::Tool(NamedTool { name: "f".to_owned() });
    request.response_format = ResponseFormat::Json { schema: schema.clone() };
    request.max_output_tokens = Some(8);
    request.temperature = Some(0.0);
    request.seed = Some(7);

    parts(&*model, request);

    let body = bodies(&endpoint).into_iter().next().expect("a body");
    assert_eq!(body["tool_choice"], json!({ "type": "function", "name": "f" }));
    assert_eq!(
        body["text"],
        json!({ "format": { "type": "json_schema", "name": "output", "schema": schema } })
    );
    assert_eq!(body["max_output_tokens"], json!(8));
    // The number 0, which the body writes as ECMAScript does (`0`).
    assert_eq!(body["temperature"].as_f64(), Some(0.0));
    assert!(body.get("seed").is_none());
}

/// given a single tool call and each terminal event, when the reply is read, then completed with
/// a tool call finishes tool-calls, incomplete gives length, content-filter or other, and a stream
/// with no terminal event finishes interrupted after the tool call it streamed
#[test]
fn terminal_events_finish() {
    let finish_of = |events: Vec<Value>| -> Value {
        let (model, _) = model_streaming(events, ResponsesOptions::default());
        json_parts(&parts(&*model, ask("Hi"))).pop().expect("a last part")
    };
    let one_call = || vec![added(0, call("c1", "f", "{}"))];
    let incomplete = |reason: &str| {
        json!({
            "type": "response.incomplete",
            "response": { "status": "incomplete", "incomplete_details": { "reason": reason }, "output": [] },
        })
    };

    let mut events = one_call();
    events.push(completed(Some(json!({ "input_tokens": 5, "output_tokens": 2 })), vec![]));
    assert_eq!(
        finish_of(events),
        json!({
            "type": "finish",
            "finishReason": { "unified": "tool-calls", "raw": "completed" },
            "usage": { "inputTokens": 5, "outputTokens": 2 },
        })
    );
    assert_eq!(
        finish_of(vec![completed(None, vec![])]),
        json!({ "type": "finish", "finishReason": { "unified": "stop", "raw": "completed" } })
    );
    assert_eq!(
        finish_of(vec![incomplete("max_output_tokens")])["finishReason"]["unified"],
        json!("length")
    );
    assert_eq!(
        finish_of(vec![incomplete("content_filter")])["finishReason"]["unified"],
        json!("content-filter")
    );
    assert_eq!(
        finish_of(vec![incomplete("something_new")])["finishReason"]["unified"],
        json!("other")
    );
    let (model, _) = model_streaming(one_call(), ResponsesOptions::default());
    assert_eq!(
        json_parts(&parts(&*model, ask("Hi"))),
        [
            json!({ "type": "tool-call", "callId": "c1", "name": "f", "input": "{}" }),
            json!({ "type": "finish", "finishReason": { "unified": "interrupted" } }),
        ]
    );
}

// Regression test of the M7 judge's findings F1 and F2 (empty item ids, a done item without
// arguments): keep it when rationalising (G-2).
/// given function calls with empty item ids, out of order, a finished item without arguments and
/// a function call found only in the terminal output, when the reply is read, then each tool call
/// keeps its own arguments and they come out in output order, the late one last
#[test]
fn tool_calls_keep_their_arguments() {
    let (model, _) = model_streaming(
        vec![
            added(2, call("c3", "h", "{\"c\":3}")),
            added(0, call("c1", "f", "")),
            arguments_delta(0, "{\"a\":1}"),
            added(1, call("c2", "g", "")),
            arguments_delta(1, "{\"b\":2}"),
            // The finished item of c1 carries no arguments: the streamed ones stay.
            done(0, json!({ "type": "function_call", "id": "", "call_id": "c1", "name": "f" })),
            completed(None, vec![call("c1", "f", "{\"a\":1}"), call("c4", "k", "{\"d\":4}")]),
        ],
        ResponsesOptions::default(),
    );

    let parts = json_parts(&parts(&*model, ask("Hi")));

    let calls: Vec<&Value> = parts.iter().filter(|part| part["type"] == "tool-call").collect();
    assert_eq!(
        calls,
        [
            &json!({ "type": "tool-call", "callId": "c1", "name": "f", "input": "{\"a\":1}" }),
            &json!({ "type": "tool-call", "callId": "c2", "name": "g", "input": "{\"b\":2}" }),
            &json!({ "type": "tool-call", "callId": "c3", "name": "h", "input": "{\"c\":3}" }),
            &json!({ "type": "tool-call", "callId": "c4", "name": "k", "input": "{\"d\":4}" }),
        ]
    );
}

/// given a reasoning item with raw text and no encrypted_content, when the model runs without and
/// then with reasoningText, then the first drops it entirely and the second keeps the text and
/// sends it back as the item content
#[test]
fn raw_reasoning_text() {
    let thought = json!({
        "type": "reasoning",
        "id": "rs_1",
        "summary": [],
        "content": [{ "type": "reasoning_text", "text": "The user wants Paris." }],
    });
    let events = vec![done(0, thought), done(1, call("c1", "f", "{}")), completed(None, vec![])];

    let (plain, _) = model_streaming(events.clone(), ResponsesOptions::default());
    let plain = parts(&*plain, ask("Hi"));
    assert!(
        !plain.iter().any(|part| matches!(part, ModelStreamPart::ProviderData(_))),
        "{plain:?}"
    );

    let mut options = ResponsesOptions::default();
    options.reasoning_text = true;
    let (raw, endpoint) = model_streaming(events, options);
    let kept: Vec<Value> = json_parts(&parts(&*raw, ask("Hi")))
        .into_iter()
        .filter(|part| part["type"] == "provider-data")
        .collect();
    assert_eq!(kept.len(), 1, "{kept:?}");
    assert_eq!(kept[0]["source"], json!("open-responses/p"));
    let mut content = kept.clone();
    content.push(json!({ "type": "tool-call", "callId": "c1", "name": "f", "input": "{}" }));
    let mut next = ask("Hi");
    next.messages.to_mut().push(message(json!({ "role": "assistant", "content": content })));
    parts(&*raw, next);
    assert_eq!(
        bodies(&endpoint)[1]["input"][1],
        json!({
            "type": "reasoning",
            "summary": [],
            "content": [{ "type": "reasoning_text", "text": "The user wants Paris." }],
        })
    );
}

/// given provider data from another provider or another wire format, when this provider builds
/// its next request, then only its own reasoning items go back
#[test]
fn only_own_reasoning_goes_back() {
    let item = |source: &str, encrypted: &str| {
        json!({
            "type": "provider-data",
            "source": source,
            "data": {
                "item": { "type": "reasoning", "summary": [], "encrypted_content": encrypted },
                "text": false,
                "calls": 0,
            },
        })
    };
    let (model, endpoint) =
        model_streaming(vec![completed(None, vec![])], ResponsesOptions::default());
    let mut request: ModelRequest = ask("Hi");
    request.messages.to_mut().push(message(json!({
        "role": "assistant",
        "content": [
            item("open-responses/p", "mine"),
            item("open-responses/other", "theirs"),
            item("messages/p", "another-format"),
            { "type": "text", "text": "Hello." },
        ],
    })));

    parts(&*model, request);

    let input = bodies(&endpoint).into_iter().next().expect("a body")["input"].clone();
    assert_eq!(
        input.as_array().expect("an input list")[1..],
        [
            json!({ "type": "reasoning", "summary": [], "encrypted_content": "mine" }),
            json!({ "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "Hello." }] }),
        ]
    );
}

/// given an error event, a failed response and a route the server does not serve, when the reply
/// is read, then each ends the stream with one error part holding a ProviderError, and no finish
/// part
#[test]
fn failures_end_with_one_error_part() {
    let error_event = json!({
        "type": "error",
        "error": { "type": "server_error", "code": "model_overloaded", "message": "The model is overloaded." },
    });
    let failed = json!({
        "type": "response.failed",
        "response": { "status": "failed", "error": { "code": "rate_limit_exceeded", "message": "Slow down." } },
    });
    let read = |events: Vec<Value>| {
        let (model, _) = model_streaming(events, ResponsesOptions::default());
        parts(&*model, ask("Hi"))
    };
    for events in [vec![error_event.clone(), failed.clone()], vec![failed.clone()]] {
        let parts = read(events);
        assert_eq!(parts.len(), 1, "{parts:?}");
        let ModelStreamPart::Error { error, .. } = &parts[0] else { panic!("{parts:?}") };
        assert!(ProviderError::from_value(error).is_some(), "{error}");
    }
    let first = read(vec![error_event, failed]);
    let ModelStreamPart::Error { error, .. } = &first[0] else { panic!("{first:?}") };
    let error = ProviderError::from_value(error).expect("a provider error");
    assert_eq!(error.provider_code.as_deref(), Some("model_overloaded"));
    assert_eq!(error.message, "The model is overloaded.");

    let unserved = Endpoint::new(|_, _| {
        let body = json!({ "error": { "message": "route not supported for this model", "type": "route_not_supported" } });
        reply(422, &[("content-type", "application/json")], &body.to_string())
    });
    let provider =
        provider_with(Arc::new(unserved), |config| config.base_url = BASE_URL.to_owned());
    let model = provider.responses("chat-model", ResponsesOptions::default()).expect("a model");
    let parts = parts(&*model, ask("Hi"));
    let ModelStreamPart::Error { error, .. } = parts.first().expect("an error part") else {
        panic!("{parts:?}")
    };
    let error = ProviderError::from_value(error).expect("a provider error");
    assert_eq!(error.status, 422);
    assert_eq!(error.provider_code.as_deref(), Some("route_not_supported"));
    assert!(!error.retryable);
}
