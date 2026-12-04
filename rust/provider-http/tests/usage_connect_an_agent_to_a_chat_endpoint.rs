// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/usage/connect-an-agent-to-a-chat-endpoint.test.ts
//!
//! User task: connect an agent to a chat-completions endpoint, with a key the application reads
//! from its secret store at each request. The endpoint is an in-memory transport, so the program
//! runs offline; in an application, the transport is the caller's HTTP client. Retries wait
//! through the transport's `sleep`.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{
    Agent, AgentEvent, AgentOptions, BoxError, Budget, Effect, RunHandle, RunOptions, RunResult,
    Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_provider_http::{HttpProvider, HttpProviderConfig, resolvable};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;
use support::{Answer, Scripted, body_of, header_of, provider_with, reply};

const BASE_URL: &str = "https://inference.example.com/v1";

/// Your secret store, read at every request. A fake value: never a real key in code.
fn read_secret(name: &str) -> String {
    let secrets = HashMap::from([("INFERENCE_API_KEY", "fake-key")]);
    secrets.get(name).map(|value| (*value).to_owned()).unwrap_or_default()
}

/// One server-sent event of the chat-completions streaming format.
fn chunk(value: &Value) -> String {
    format!("data: {value}\n\n")
}

fn stream(events: &[String]) -> Answer {
    let body = events.concat() + "data: [DONE]\n\n";
    reply(200, &[("content-type", "text/event-stream")], &body)
}

/// The reply that asks for the tool: the tool call arrives in fragments, keyed by index; some
/// servers repeat the usage so far.
fn calling() -> Answer {
    let fragment = |call: Value| {
        let mut call = call;
        call["index"] = json!(0);
        chunk(&json!({
            "choices": [{ "index": 0, "delta": { "tool_calls": [call] } }],
            "usage": { "prompt_tokens": 100, "completion_tokens": 1 },
        }))
    };
    stream(&[
        fragment(
            json!({ "id": "call_1", "type": "function", "function": { "name": "order_status" } }),
        ),
        fragment(json!({ "function": { "arguments": "{\"orderId\":" } })),
        fragment(json!({ "function": { "arguments": "\"A-1001\"}" } })),
        chunk(&json!({
            "choices": [{ "index": 0, "delta": {}, "finish_reason": "tool_calls" }],
            "usage": { "prompt_tokens": 100, "completion_tokens": 12 },
        })),
    ])
}

/// The reply once the endpoint saw the tool result.
fn answering() -> Answer {
    stream(&[
        chunk(&json!({ "choices": [{ "index": 0, "delta": { "content": "Order A-1001 " } }] })),
        chunk(&json!({ "choices": [{ "index": 0, "delta": { "content": "has shipped." } }] })),
        chunk(&json!({
            "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }],
            "usage": { "prompt_tokens": 150, "completion_tokens": 6 },
        })),
    ])
}

struct OrderStatus;

impl Tool for OrderStatus {
    fn spec(&self) -> ToolSpec {
        let schema = json!({ "type": "object", "properties": { "orderId": { "type": "string" } } });
        ToolSpec {
            name: "order_status".to_owned(),
            description: "Look up the delivery status of an order by its id.".to_owned(),
            input_schema: schema.as_object().cloned().unwrap_or_default(),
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
        async { Ok(ToolOutput::Value(json!({ "orderId": "A-1001", "status": "shipped" }))) }.boxed()
    }
}

fn provider_at(transport: &Scripted, edit: impl FnOnce(&mut HttpProviderConfig)) -> HttpProvider {
    provider_with(Arc::new(transport.clone()), |config| {
        config.base_url = BASE_URL.to_owned();
        edit(config);
    })
}

fn agent(
    provider: &HttpProvider,
    instructions: Option<&str>,
    tools: bool,
    budget: Budget,
) -> Agent {
    let mut options = AgentOptions::default();
    options.name = "order-assistant".to_owned();
    options.instructions = instructions.map(str::to_owned);
    if tools {
        options.tools = vec![Arc::new(OrderStatus) as Arc<dyn Tool>];
    }
    let model = provider.chat("support-model", Default::default()).expect("a chat model");
    define_agent(model, budget, options).expect("a valid agent")
}

fn drive(mut run: RunHandle) -> (Vec<AgentEvent>, RunResult) {
    let events = block_on(futures::StreamExt::collect::<Vec<_>>(&mut run));
    (events, block_on(run.result()))
}

/// given a chat endpoint, an application key and an agent with one tool, when the agent runs,
/// then it calls the tool, answers from its result and sums the usage the endpoint reported for
/// both model calls; the retry options apply to each model call of the run; with a key the
/// endpoint refuses (401), the run ends with run.error holding the provider error after a single
/// request
#[test]
fn agent_over_a_chat_endpoint() {
    let endpoint = Scripted::new(vec![calling(), answering()]);
    let shop = provider_at(&endpoint, |config| {
        config.name = "shop-inference".to_owned();
        config.api_key = Some(resolvable(|| async { Ok(read_secret("INFERENCE_API_KEY")) }));
    });
    let mut budget = Budget::new(4);
    budget.max_output_tokens = Some(1_000);
    let assistant =
        agent(&shop, Some("Answer questions about orders with order_status."), true, budget);

    let (events, result) =
        drive(assistant.run("Where is order A-1001?", RunOptions::default()).expect("a run"));

    let events: Vec<Value> = events.iter().map(|event| json!(event)).collect();
    assert_eq!(events.first().map(|event| event["type"].clone()), Some(json!("run.started")));
    assert_eq!(events[0]["model"], "shop-inference:support-model");
    let call = events.iter().find(|event| event["type"] == "tool.call").expect("a tool call");
    assert_eq!(call["call"]["name"], "order_status");
    assert_eq!(call["call"]["input"], "{\"orderId\":\"A-1001\"}");
    let result = json!(result);
    assert_eq!(result["stopReason"], "end");
    assert_eq!(result["output"], "Order A-1001 has shipped.");
    assert_eq!(result["usage"], json!({ "inputTokens": 250, "outputTokens": 18 }));
    // Usage holds no total, because lugos only counts what the endpoint reports: an application
    // that wants one (for a quota or a bill) adds input and output tokens itself.
    let total = result["usage"]["inputTokens"].as_u64().unwrap_or_default()
        + result["usage"]["outputTokens"].as_u64().unwrap_or_default();
    assert_eq!(total, 268);

    // What went over the wire: the key as a bearer token, the tool, the budget, and usage asked
    // for.
    let requests = endpoint.requests();
    let urls: Vec<&str> = requests.iter().map(|request| request.url.as_str()).collect();
    assert_eq!(
        urls,
        [format!("{BASE_URL}/chat/completions"), format!("{BASE_URL}/chat/completions")]
    );
    let keys: Vec<Option<String>> =
        requests.iter().map(|request| header_of(request, "authorization")).collect();
    assert_eq!(keys, [Some("Bearer fake-key".to_owned()), Some("Bearer fake-key".to_owned())]);
    let first = body_of(&requests[0]);
    assert_eq!(first["model"], "support-model");
    assert_eq!(first["stream"], true);
    assert_eq!(first["stream_options"], json!({ "include_usage": true }));
    assert_eq!(first["max_tokens"], 1_000);
    assert_eq!(first["tool_choice"], "auto");
    assert_eq!(first["tools"][0]["type"], "function");
    assert_eq!(first["tools"][0]["function"]["name"], "order_status");
    assert_eq!(first["tools"].as_array().map(Vec::len), Some(1));
    let second = body_of(&requests[1]);
    assert_eq!(
        second["messages"].as_array().and_then(|messages| messages.last()),
        Some(&json!({
            "role": "tool",
            "tool_call_id": "call_1",
            "content": "{\"orderId\":\"A-1001\",\"status\":\"shipped\"}",
        }))
    );

    // The provider options apply to every model call the agent makes: with max_retries and the
    // transport's sleep, a 503 before each of the two model calls is retried, and the run ends as
    // before.
    let busy_first = Scripted::new(vec![
        reply(503, &[], "busy"),
        calling(),
        reply(503, &[], "busy"),
        answering(),
    ]);
    let patient = provider_at(&busy_first, |config| {
        config.api_key = Some(resolvable(|| async { Ok(read_secret("INFERENCE_API_KEY")) }));
        config.max_retries = 1;
        config.random = Some(Arc::new(|| 0.0)); // no jitter
    });
    let (_, retried) = drive(
        agent(&patient, None, true, Budget::new(4))
            .run("Where is order A-1001?", RunOptions::default())
            .expect("a run"),
    );
    let retried = json!(retried);
    assert_eq!(retried["stopReason"], "end");
    assert_eq!(retried["output"], "Order A-1001 has shipped.");
    assert_eq!(busy_first.requests().len(), 4);
    assert_eq!(busy_first.sleeps(), vec![500, 500]);

    // The error a user meets most: the endpoint refuses the key (401). It is not retried, and the
    // run ends with run.error holding the provider error.
    let refusing = Scripted::new(vec![reply(
        401,
        &[],
        &json!({ "error": { "message": "invalid key", "type": "auth" } }).to_string(),
    )]);
    let rejected = provider_at(&refusing, |config| {
        config.api_key = Some(resolvable(|| async { Ok("wrong-key".to_owned()) }));
    });
    let (_, failed) = drive(
        agent(&rejected, None, false, Budget::new(2))
            .run("Where is order A-1001?", RunOptions::default())
            .expect("a run"),
    );

    assert_eq!(refusing.requests().len(), 1);
    assert_eq!(failed.stop_reason, None);
    let error = failed.error.expect("a run error");
    assert_eq!(
        (error.name.as_str(), error.code.as_deref(), error.message.as_str()),
        ("ProviderError", Some("provider_error"), "invalid key")
    );
}
