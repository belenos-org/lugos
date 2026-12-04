// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/provider-http/test/conformance/live-replay.test.ts
//!
//! The live smoke cases, replayed offline from the cassettes they recorded under
//! `packages/provider-http/test/cassettes/live/<case>/`, read in place. Each test sends the exact
//! request the live case sent, so `record_replay` matches it, and asserts what the real API
//! returned. The project id in the base URL is a placeholder: the recorder redacted it from the
//! cassette URLs. The agent run is also the `driver: "code"` event fixture
//! `conformance/fixtures/events/live-replay/chat-tool.jsonl` (FR-LANG21).

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{
    AgentEvent, AgentOptions, BoxError, Budget, Effect, EmbeddingRequest, ModelRequest,
    ModelStreamPart, RunOptions, Tool, ToolContext, ToolOutput, ToolSpec, TranscriptionRequest,
    TranscriptionResponse, TranscriptionSegment, define_agent,
};
use lugos_provider_http::{HttpProvider, resolvable};
use lugos_testing::{canonical, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Replay, body_of, cassettes, header_of, json_parts, parts, provider_with};

const BASE_URL: &str = "https://api.scaleway.ai/00000000-0000-4000-8000-000000000000/v1";
const CHAT_MODEL: &str = "mistral-small-3.2-24b-instruct-2506";
const EMBEDDING_MODEL: &str = "qwen3-embedding-8b";
const TRANSCRIPTION_MODEL: &str = "whisper-large-v3";

/// A provider over the live cassettes of one case, and the transport that records the requests.
fn replay_case(name: &str) -> (HttpProvider, Replay) {
    let replay = Replay::new(&format!("live/{name}"));
    let provider = provider_with(Arc::new(replay.clone()), |config| {
        config.name = "scaleway".to_owned();
        config.base_url = BASE_URL.to_owned();
        config.api_key = Some(resolvable(|| async { Ok("test".to_owned()) }));
    });
    (provider, replay)
}

/// One second of a 440 Hz tone, byte for byte the audio the live transcription case sent.
fn tone_wav() -> Vec<u8> {
    let (seconds, rate, frequency) = (1u32, 16_000u32, 440.0f64);
    let samples = seconds * rate;
    let mut bytes = Vec::with_capacity(44 + samples as usize * 2);
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&(36 + samples * 2).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&rate.to_le_bytes());
    bytes.extend_from_slice(&(rate * 2).to_le_bytes());
    bytes.extend_from_slice(&2u16.to_le_bytes());
    bytes.extend_from_slice(&16u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&(samples * 2).to_le_bytes());
    for index in 0..samples {
        let sample =
            (2.0 * std::f64::consts::PI * frequency * f64::from(index) / f64::from(rate)).sin();
        // ECMAScript's Math.round: halves round up.
        let value = (sample * 0.3 * 32_767.0 + 0.5).floor() as i16;
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

fn city_schema() -> Value {
    json!({
        "type": "object",
        "properties": { "city": { "type": "string" }, "country": { "type": "string" } },
        "required": ["city", "country"],
        "additionalProperties": false,
    })
}

/// The json-schema case's request, exactly as the live case sent it.
fn stream_city() -> (Vec<ModelStreamPart>, Replay) {
    let (provider, replay) = replay_case("chat-json-schema");
    let request: ModelRequest = serde_json::from_value(json!({
        "messages": [{
            "role": "user",
            "content": [{ "type": "text", "text": "Name the capital of France and its country." }],
        }],
        "tools": [],
        "toolChoice": "auto",
        "responseFormat": { "type": "json", "schema": city_schema() },
        "maxOutputTokens": 100,
        "temperature": 0,
    }))
    .expect("a model request");
    let model = provider.chat(CHAT_MODEL, Default::default()).expect("a chat model");
    (parts(model.as_ref(), request), replay)
}

/// The weather tool of the live case, which records its inputs.
struct GetWeather(Arc<Mutex<Vec<Value>>>);

impl Tool for GetWeather {
    fn spec(&self) -> ToolSpec {
        let schema = json!({
            "type": "object",
            "properties": { "city": { "type": "string" } },
            "required": ["city"],
        });
        ToolSpec {
            name: "get_weather".to_owned(),
            description: "The current weather in a city. The only source of weather data."
                .to_owned(),
            input_schema: schema.as_object().cloned().unwrap_or_default(),
        }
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
        async { Ok(ToolOutput::Value(json!({ "condition": "light rain", "temperatureC": 9 }))) }
            .boxed()
    }
}

/// The lines of an event fixture after its header, in canonical form.
fn fixture(name: &str) -> Vec<String> {
    let path = format!("{}/../../conformance/fixtures/events/{name}", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the fixture is readable");
    let lines = text.lines().skip(1);
    lines.map(|line| canonical(&serde_json::from_str(line).expect("JSON"))).collect()
}

/// given the live chat-tool cassettes, when the agent runs, then it calls get_weather with the
/// recorded input, ends with the recorded answer and sums the usage of both model calls
#[test]
fn live_chat_tool_agent_run() {
    let (provider, replay) = replay_case("chat-tool");
    let inputs = Arc::new(Mutex::new(Vec::new()));
    let mut options = AgentOptions::default();
    options.name = "live-smoke".to_owned();
    options.instructions = Some(
        "You have no weather knowledge of your own: always call get_weather before answering. \
         Answer in one short sentence."
            .to_owned(),
    );
    options.tools = vec![Arc::new(GetWeather(inputs.clone())) as Arc<dyn Tool>];
    // Date.UTC(2026, 10, 30)
    options.clock = Some(Arc::new(fixed_clock(1_795_996_800_000, 0)));
    options.ids = Some(Arc::new(sequential_ids("live-")));
    let mut budget = Budget::new(3);
    budget.max_output_tokens = Some(200);
    let model = provider.chat(CHAT_MODEL, Default::default()).expect("a chat model");
    let agent = define_agent(model, budget, options).expect("a valid agent");

    let mut run =
        agent.run("What is the weather in Paris right now?", RunOptions::default()).expect("a run");
    let events: Vec<AgentEvent> = block_on(futures::StreamExt::collect(&mut run));
    let result = block_on(run.result());

    assert_eq!(replay.requests().len(), 2);
    assert_eq!(result.error, None);
    assert_eq!(json!(result)["stopReason"], "end");
    // The arguments arrived in two fragments, `{"city": "Paris"` then `}`.
    assert_eq!(*inputs.lock().expect("unpoisoned"), vec![json!({ "city": "Paris" })]);
    let results = events.iter().filter(|event| json!(event)["type"] == "tool.result").count();
    assert_eq!(results, 1);
    assert_eq!(
        result.output,
        Some(json!("The weather in Paris is light rain with a temperature of 9°C."))
    );
    // Each model call reported usage in a final chunk with no choices: 105 + 146 and 12 + 16.
    assert_eq!(json!(result.usage), json!({ "inputTokens": 251, "outputTokens": 28 }));

    // FR-LANG21: the run is the event fixture, line by line in canonical form.
    let mut lines: Vec<String> = events.iter().map(|event| canonical(&json!(event))).collect();
    lines.push(canonical(&json!({ "result": result })));
    assert_eq!(lines, fixture("live-replay/chat-tool.jsonl"));
}

/// FR-P1: given the live chat-json-schema cassette, with usage in a final chunk, when it is
/// streamed, then text deltas, the last reported usage and the mapped finish reason come out
#[test]
fn live_json_schema_stream() {
    let (read, _) = stream_city();

    let parts = json_parts(&read);
    assert!(parts.iter().filter(|part| part["type"] == "text-delta").count() > 1, "{parts:?}");
    assert_eq!(
        parts.last(),
        Some(&json!({
            "type": "finish",
            "finishReason": { "unified": "stop", "raw": "stop" },
            "usage": { "inputTokens": 12, "outputTokens": 15 },
        }))
    );
}

/// FR-P3: given responseFormat json and the live chat-json-schema cassette, when the request is
/// sent, then its body contains response_format { type: 'json_schema', … } and
/// stream_options.include_usage, and the reply is JSON with the required keys
#[test]
fn live_json_schema_request() {
    let (read, replay) = stream_city();

    let sent = replay.requests();
    assert_eq!(sent.len(), 1);
    let body = body_of(&sent[0]);
    assert_eq!(
        body["response_format"],
        json!({ "type": "json_schema", "json_schema": { "name": "output", "schema": city_schema() } })
    );
    assert_eq!(body["stream"], true);
    assert_eq!(body["stream_options"], json!({ "include_usage": true }));
    let text: String = read
        .iter()
        .map(|part| match part {
            ModelStreamPart::TextDelta { delta } => delta.as_str(),
            _ => "",
        })
        .collect();
    let answer: Value = serde_json::from_str(&text).expect("a JSON reply");
    assert_eq!(answer, json!({ "city": "Paris", "country": "France" }));
}

/// FR-P7: given the live embeddings cassette, when embed runs, then two vectors of 4,096
/// dimensions come out in input order
#[test]
fn live_embeddings() {
    let (provider, replay) = replay_case("embeddings");
    let mut request = EmbeddingRequest::default();
    request.values =
        vec!["The cat sleeps on the sofa.".to_owned(), "Le chat dort sur le canapé.".to_owned()];
    let response = block_on(
        provider.embedding(EMBEDDING_MODEL, Default::default()).expect("a model").embed(request),
    )
    .expect("embeddings");

    assert_eq!(replay.requests().len(), 1);
    let lengths: Vec<usize> = response.embeddings.iter().map(Vec::len).collect();
    assert_eq!(lengths, [4096, 4096]);
    assert!(response.embeddings.iter().flatten().all(|value| value.is_finite()));
    assert_eq!(response.input_tokens, Some(18));

    // Input order: the vector at position i is the one the API returned with `index: i`.
    let file = cassettes("live/embeddings")
        .join("001-post-00000000-0000-4000-8000-000000000000-v1-embeddings.json");
    let cassette: Value =
        serde_json::from_str(&std::fs::read_to_string(file).expect("readable")).expect("JSON");
    let raw: Value =
        serde_json::from_str(cassette["response"]["body"].as_str().expect("a text body"))
            .expect("JSON");
    let data = raw["data"].as_array().cloned().unwrap_or_default();
    let by_index = |index: u64| -> Vec<f64> {
        let entry = data.iter().find(|entry| entry["index"] == index).expect("an entry");
        let values = entry["embedding"].as_array().expect("an array");
        values.iter().map(|value| value.as_f64().expect("a number")).collect()
    };
    assert_eq!(data.len(), 2);
    assert_eq!(response.embeddings, vec![by_index(0), by_index(1)]);
}

/// FR-P8: given the live transcription cassette, when transcribe runs, then a multipart body with
/// file and model is sent, and the text, the language and the returned segments come out
#[test]
fn live_transcription() {
    let (provider, replay) = replay_case("transcription");
    let mut request = TranscriptionRequest::default();
    request.audio = tone_wav();
    request.media_type = "audio/wav".to_owned();
    let response = block_on(
        provider
            .transcription(TRANSCRIPTION_MODEL, Default::default())
            .expect("a model")
            .transcribe(request),
    )
    .expect("a transcript");

    let sent = replay.requests();
    assert_eq!(sent.len(), 1);
    let content_type = header_of(&sent[0], "content-type").unwrap_or_default();
    assert!(content_type.starts_with("multipart/form-data; boundary="), "{content_type}");
    // record_replay matched the form part by part (file name, media type, size and digest of the
    // file; the model and response_format fields): the checks of the reference's formData().
    let text = String::from_utf8_lossy(&sent[0].body);
    assert!(text.contains(&format!("name=\"model\"\r\n\r\n{TRANSCRIPTION_MODEL}\r\n")), "{text}");
    assert!(text.contains("name=\"response_format\"\r\n\r\nverbose_json\r\n"));
    assert!(text.contains("name=\"file\"; filename=\"audio.wav\"\r\n"));
    assert_eq!(
        response,
        TranscriptionResponse {
            text: ".".to_owned(),
            segments: vec![TranscriptionSegment { start: 0.0, end: 1.0, text: ".".to_owned() }],
            language: Some("en".to_owned()),
        }
    );
}
