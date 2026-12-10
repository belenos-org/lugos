// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port packages/provider-http/test/usage/send-a-tool-image-through-a-chat-endpoint.test.ts
//! at M21's pin move (ADR 0026 §7).
//!
//! User task: use a tool that returns an image (tool content) with a chat-completions endpoint. A
//! chat `tool` message holds text only, so the adapter refuses the model call that would carry the
//! image, before sending it: a `ProviderError` coded `ProviderErrorCode::MappingUnsupported`, not
//! retryable and not charged. The tool has already run. The remedy is a `prepare_model`
//! middleware that sends each tool content's JSON output alone; the Responses and Messages
//! formats carry the image as it is.
//!
//! The endpoint is an in-memory transport, so the program runs offline.

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::stream::{self, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Effect, ImagePart, Message, Middleware, RunOptions,
    Tool, ToolContext, ToolOutput, ToolPart, ToolResultKind, ToolSpec, UserPart, define_agent,
    tool_content,
};
use lugos_provider_http::{
    HttpProviderConfig, HttpRequest, HttpResponse, HttpTransport, ProviderError, ProviderErrorCode,
    http_provider, resolvable,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

fn chunk(value: &Value) -> String {
    format!("data: {value}\n\n")
}

/// A chat endpoint that asks for the chart first, then answers; it keeps each body it receives.
#[derive(Clone, Default)]
struct ChatEndpoint(Arc<Mutex<Vec<Value>>>);

impl ChatEndpoint {
    fn bodies(&self) -> Vec<Value> {
        self.0.lock().map(|bodies| bodies.clone()).unwrap_or_default()
    }
}

impl HttpTransport for ChatEndpoint {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        let body: Value = serde_json::from_slice(&request.body).unwrap_or(Value::Null);
        let count = self.0.lock().map(|mut bodies| {
            bodies.push(body);
            bodies.len()
        });
        let done = chunk(
            &json!({ "choices": [], "usage": { "prompt_tokens": 40, "completion_tokens": 5 } }),
        );
        let events = if count.unwrap_or_default() > 1 {
            let text = json!({ "choices": [{ "index": 0, "delta": { "content": "Sales peak in June." } }] });
            [chunk(&text), done].concat()
        } else {
            let call = json!({
                "index": 0, "id": "call_1", "type": "function",
                "function": { "name": "plot_sales", "arguments": "{}" },
            });
            let asking = json!({
                "choices": [{ "index": 0, "delta": { "tool_calls": [call] }, "finish_reason": "tool_calls" }],
            });
            [chunk(&asking), done].concat()
        };
        let text = events + "data: [DONE]\n\n";
        let headers = vec![("content-type".to_owned(), "text/event-stream".to_owned())];
        let body = stream::iter([Ok::<_, BoxError>(text.into_bytes())]).boxed();
        async move { Ok(HttpResponse { status: 200, headers, body }) }.boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        async {}.boxed()
    }
}

/// A real 1×1 PNG, base64-encoded.
const PIXEL: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

struct PlotSales;

impl Tool for PlotSales {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "plot_sales".to_owned(),
            description: "Plot the monthly sales as a chart.".to_owned(),
            input_schema: json!({ "type": "object" }).as_object().cloned().unwrap_or_default(),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let chart = UserPart::Image(ImagePart {
            media_type: "image/png".to_owned(),
            data: Some(PIXEL.to_owned()),
            url: None,
        });
        async move { Ok(tool_content(vec![chart], json!({ "peak": "June" }))) }.boxed()
    }
}

/// The remedy: each tool content result goes to the model as its JSON output alone.
fn output_only() -> Middleware {
    let mut middleware = Middleware::default();
    middleware.prepare_model = Some(Arc::new(|_, mut request| {
        for message in request.messages.to_mut() {
            let Message::Tool { content } = message else { continue };
            for part in content.iter_mut() {
                let ToolPart::ToolResult(result) = part else { continue };
                if result.kind == ToolResultKind::Content {
                    result.kind = ToolResultKind::Value;
                    result.content = None;
                }
            }
        }
        futures::future::ready(Ok(request)).boxed()
    }));
    middleware
}

fn run(middleware: Vec<Middleware>) -> (Vec<Value>, Vec<Value>) {
    let endpoint = ChatEndpoint::default();
    let mut config =
        HttpProviderConfig::new("https://inference.example.com/v1", Arc::new(endpoint.clone()));
    config.api_key = Some(resolvable(|| async { Ok("fake-key".to_owned()) }));
    let provider = http_provider(config).expect("a provider");
    let mut options = AgentOptions::<()>::default();
    options.name = "analyst".to_owned();
    options.tools = vec![Arc::new(PlotSales) as Arc<dyn Tool>];
    options.middleware = middleware;
    let model = provider.chat("vision-model", Default::default()).expect("a chat model");
    let analyst = define_agent(model, Budget::new(2), options).expect("an agent");
    let handle = analyst.run("How did sales go?", RunOptions::default()).expect("a run");
    let events: Vec<AgentEvent> = block_on(handle.collect());
    (events.iter().map(|event| json!(event)).collect(), endpoint.bodies())
}

/// given a tool that returns an image and a chat endpoint, when the agent runs, then the second
/// model call is refused before it is sent with mapping_unsupported; with a middleware that sends
/// the tool output alone, the run answers
#[test]
fn send_a_tool_image_through_a_chat_endpoint() {
    let (events, bodies) = run(Vec::new());
    assert_eq!(bodies.len(), 1);
    let last = events.last().cloned().unwrap_or_default();
    assert_eq!(last["type"], "run.error");
    assert_eq!(last["error"]["name"], "ProviderError");
    assert_eq!(last["error"]["code"], ProviderErrorCode::MappingUnsupported.as_str());
    // Only the first model call was sent, so only its usage was charged.
    assert_eq!(events.iter().filter(|event| event["type"] == "usage").count(), 1);
    // The code a model port yields for it, before any request.
    let error = ProviderError::new(ProviderErrorCode::MappingUnsupported, 0, "refused");
    assert!(!error.retryable);

    let (events, bodies) = run(vec![output_only()]);
    assert_eq!(bodies.len(), 2);
    assert_eq!(
        bodies[1]["messages"].as_array().and_then(|messages| messages.last()),
        Some(
            &json!({ "role": "tool", "tool_call_id": "call_1", "content": "{\"peak\":\"June\"}" })
        )
    );
    assert_eq!(
        events.last(),
        Some(
            &json!({ "type": "run.finished", "stopReason": "end", "output": "Sales peak in June." })
        )
    );
}
