// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/conformance/responses-live-replay.test.ts
//!
//! The live Open Responses session of M7, replayed offline from the cassettes it recorded under
//! `packages/provider-http/test/cassettes/live-m7/`, read in place. Each test sends the exact
//! request the live case sent, so the replay matches it, and asserts what the real server
//! returned.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::stream::BoxStream;
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Effect, ModelPort, ModelRequest, ModelStreamPart,
    RunOptions, RunResult, StopReason, Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_provider_http::{
    HttpProvider, HttpProviderConfig, ResponsesOptions, http_provider, resolvable,
};
use lugos_testing::{fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Replay, json_parts, parts, provider_error};

const BASE_URL: &str = "https://api.scaleway.ai/v1";
const MODEL: &str = "gpt-oss-120b";
const CHAT_MODEL: &str = "mistral-small-3.2-24b-instruct-2506";
const SYSTEM: &str = "You are a terse assistant. Answer in one short sentence.";
const QUESTION: &str = "What is the weather in Paris?";

fn weather_schema() -> Value {
    json!({ "type": "object", "properties": { "city": { "type": "string" } }, "required": ["city"] })
}

/// A provider over the live cassettes of one case.
fn replay_case(name: &str) -> HttpProvider {
    let mut config =
        HttpProviderConfig::new(BASE_URL, Arc::new(Replay::new(&format!("live-m7/{name}"))));
    config.name = "scaleway".to_owned();
    config.api_key = Some(resolvable(|| async { Ok("test".to_owned()) }));
    http_provider(config).expect("a valid configuration")
}

fn responses(provider: &HttpProvider, model: &str) -> Arc<dyn ModelPort> {
    provider.responses(model, ResponsesOptions::default()).expect("a model")
}

/// The same model call the live case made, collected part by part.
fn stream(
    model: &Arc<dyn ModelPort>,
    max_output_tokens: Option<u64>,
    tool_choice: Option<Value>,
) -> Vec<ModelStreamPart> {
    let tools = match tool_choice {
        None => json!([]),
        Some(_) => {
            json!([{ "name": "get_weather", "description": "Gives the weather of a city.", "inputSchema": weather_schema() }])
        }
    };
    let mut request: ModelRequest = serde_json::from_value(json!({
        "messages": [
            { "role": "system", "content": SYSTEM },
            { "role": "user", "content": [{ "type": "text", "text": QUESTION }] },
        ],
        "tools": tools,
        "toolChoice": tool_choice.unwrap_or(json!("auto")),
        "responseFormat": { "type": "text" },
        "temperature": 0,
    }))
    .expect("a model request");
    request.max_output_tokens = max_output_tokens;
    parts(model.as_ref(), request)
}

fn text(parts: &[ModelStreamPart]) -> String {
    let deltas = parts.iter().map(|part| match part {
        ModelStreamPart::TextDelta { delta } => delta.as_str(),
        _ => "",
    });
    deltas.collect()
}

/// route on a chat model: the 422 route_not_supported becomes one error part
#[test]
fn route_on_a_chat_model() {
    let parts = stream(&responses(&replay_case("route-chat-model"), CHAT_MODEL), None, None);
    assert_eq!(parts.len(), 1, "{parts:?}");
    assert!(matches!(parts[0], ModelStreamPart::Error { .. }));
    assert!(provider_error(&parts[0]).message.contains("is not supported for model"));
}

/// text: a system input item and a question give text and finish stop
#[test]
fn text_with_a_system_item() {
    let parts = stream(&responses(&replay_case("text"), MODEL), None, None);
    assert!(text(&parts).contains("Paris"));
    assert_eq!(
        json_parts(&parts).last(),
        Some(&json!({
            "type": "finish",
            "finishReason": { "unified": "stop", "raw": "completed" },
            "usage": { "inputTokens": 93, "outputTokens": 95, "cachedInputTokens": 0, "cacheWriteInputTokens": 0, "reasoningTokens": 65 },
        }))
    );
}

/// A `read` tool that records its inputs and answers the recorded weather.
struct Weather(Arc<Mutex<Vec<Value>>>);

impl Tool for Weather {
    fn spec(&self) -> ToolSpec {
        let spec = json!({ "name": "get_weather", "description": "Gives the weather of a city.", "inputSchema": weather_schema() });
        serde_json::from_value(spec).expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        input: Value,
        _ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.0.lock().expect("unpoisoned").push(input);
        Box::pin(async {
            // The reference's tool returns the object, which it sends as JSON text in insertion
            // order; a Rust JSON object keeps its keys sorted (divergence D-9), so the tool
            // returns that text itself, which goes out unchanged and matches the cassette.
            Ok(ToolOutput::Value(json!(r#"{"city":"Paris","sky":"sunny","celsius":21}"#)))
        })
    }
}

/// A model whose every request has temperature 0, as the live case sent.
struct Cold(Arc<dyn ModelPort>);

impl ModelPort for Cold {
    fn id(&self) -> &str {
        self.0.id()
    }

    fn stream(&self, mut request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        request.temperature = Some(0.0);
        self.0.stream(request)
    }
}

/// tool loop: function_call_output is accepted and the agent answers from it
#[test]
fn tool_loop() {
    let inputs = Arc::new(Mutex::new(Vec::new()));
    let base = responses(&replay_case("tool-loop"), MODEL);
    let mut options = AgentOptions::<()>::default();
    options.name = "live-responses".to_owned();
    options.instructions =
        Some(format!("{SYSTEM} Use the get_weather tool, then answer from its result."));
    options.tools = vec![Arc::new(Weather(Arc::clone(&inputs)))];
    options.clock = Some(Arc::new(fixed_clock(1_796_169_600_000, 0)));
    options.ids = Some(Arc::new(sequential_ids("tool-loop-")));
    let mut budget = Budget::new(3);
    budget.max_output_tokens = Some(300);
    let agent = define_agent(Arc::new(Cold(base)), budget, options).expect("a valid agent");
    let events: Vec<AgentEvent> =
        block_on(agent.run(QUESTION, RunOptions::default()).expect("the run starts").collect());
    let result = RunResult::from_events(&events);
    assert_eq!(result.stop_reason, Some(StopReason::End), "{events:?}");
    assert_eq!(*inputs.lock().expect("unpoisoned"), [json!({ "city": "Paris" })]);
    // The model separates the number and the unit with a narrow no-break space (U+202F).
    assert_eq!(result.output, Some(json!("Paris is sunny and 21\u{202f}°C.")));
}

/// named tool_choice: the named tool is called and the finish is tool-calls
#[test]
fn named_tool_choice() {
    let parts = stream(
        &responses(&replay_case("tool-choice-named"), MODEL),
        None,
        Some(json!({ "type": "tool", "name": "get_weather" })),
    );
    let calls: Vec<&str> = parts
        .iter()
        .filter_map(|part| match part {
            ModelStreamPart::ToolCall(call) => Some(call.name.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(calls, ["get_weather"]);
    let last = json_parts(&parts).last().cloned().unwrap_or_default();
    assert_eq!(last["type"], "finish");
    assert_eq!(last["finishReason"], json!({ "unified": "tool-calls", "raw": "completed" }));
}

/// max_output_tokens 8: accepted below 16, and the reply ends with length
#[test]
fn max_output_tokens_below_sixteen() {
    let parts = stream(&responses(&replay_case("max-output-tokens-8"), MODEL), Some(8), None);
    assert_eq!(
        json_parts(&parts).last(),
        Some(&json!({
            "type": "finish",
            "finishReason": { "unified": "length", "raw": "max_output_tokens" },
            "usage": { "inputTokens": 93, "outputTokens": 8, "cachedInputTokens": 0, "cacheWriteInputTokens": 0, "reasoningTokens": 5 },
        }))
    );
}
