// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The input bound with media against the reference's `conformance/fixtures/media/budget.json`
//! (ADR 0025 §9, ADR 0026 §5): `request_byte_length` of each request for `media_tokens` 0, 2,000
//! and 6,000, and the runs of FR-MED18, each with the model calls the reference made, the bound
//! of each request and the run's last event.

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, Budget, MEDIA_TOKENS, ModelRequest, ModelStreamPart, RunInput, ToolOutput,
    define_agent, request_byte_length, request_byte_length_with, tool_content,
};
use serde_json::Value;
use std::sync::Arc;
use support::{ScriptedModel, settings, tool};

/// The fixture.
fn fixture() -> Value {
    let path =
        format!("{}/../../conformance/fixtures/media/budget.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the budget fixture is readable");
    serde_json::from_str(&text).expect("the budget fixture is JSON")
}

/// `value` with each `{ "$payload": name }` replaced by the payload's text.
fn with_payloads(value: &Value, payloads: &Value) -> Value {
    match value {
        Value::Object(entries) => match entries.get("$payload").and_then(Value::as_str) {
            Some(name) => {
                let payload = &payloads[name];
                let repeat = payload["repeat"].as_str().expect("a repeat");
                let times = payload["times"].as_u64().expect("a count");
                let text = repeat.repeat(usize::try_from(times).expect("small"));
                assert_eq!(text.len() as u64, payload["length"].as_u64().expect("a length"));
                Value::String(text)
            }
            None => Value::Object(
                entries.iter().map(|(k, v)| (k.clone(), with_payloads(v, payloads))).collect(),
            ),
        },
        Value::Array(items) => {
            Value::Array(items.iter().map(|item| with_payloads(item, payloads)).collect())
        }
        other => other.clone(),
    }
}

/// The run of a fixture entry: the model calls it made, their requests and its last event.
fn run(run: &Value) -> (Vec<ModelRequest>, Option<AgentEvent>) {
    let turns: Vec<Vec<ModelStreamPart>> =
        serde_json::from_value(run["model"]["turns"].clone()).expect("turns");
    let model = Arc::new(ScriptedModel::new(turns));
    let agent = &run["agent"];
    let mut budget = Budget::new(agent["budget"]["maxSteps"].as_u64().expect("max steps"));
    budget.max_input_tokens = agent["budget"]["maxInputTokens"].as_u64();
    budget.media_tokens = agent["budget"]["mediaTokens"].as_u64();
    let mut options = settings::<()>(agent["name"].as_str().expect("a name"));
    for each in agent["tools"].as_array().expect("tools") {
        let calls = each["calls"].clone();
        let stub = tool(each["name"].as_str().expect("a name"), move |_, ctx| {
            let call = &calls[ctx.call_id.as_str()];
            let output = match call.get("content") {
                Some(content) => tool_content(
                    serde_json::from_value(content.clone()).expect("parts"),
                    call["output"].clone(),
                ),
                None => ToolOutput::Value(call["value"].clone()),
            };
            futures::future::ready(Ok(output)).boxed()
        });
        options.tools.push(stub.arc());
    }
    let input: RunInput = serde_json::from_value(run["input"].clone()).expect("an input");
    let agent = define_agent(model.clone(), budget, options).expect("agent");
    let events: Vec<AgentEvent> =
        block_on(agent.run(input, Default::default()).expect("a run").collect());
    (model.sent(), events.last().cloned())
}

/// FR-PMD5: given the requests of media/budget.json, and its runs (allowed: max_input_tokens
/// 5,000, one inline 1 MB PNG, media_tokens by default; refused: the same with media_tokens
/// 6,000), when request_byte_length counts each request and each run runs two steps, then each
/// byte length equals the reference's for 0, 2,000 and 6,000, the allowed run makes both model
/// calls and the refused one stops with budget before the first
#[test]
fn media_bounds_and_runs_equal_the_references() {
    let fixture = fixture();
    assert_eq!(fixture["mediaTokens"].as_u64(), Some(MEDIA_TOKENS));
    let payloads = &fixture["payloads"];
    for case in fixture["byteLengths"].as_array().expect("byte lengths") {
        let name = case["name"].as_str().expect("a name");
        let request: ModelRequest =
            serde_json::from_value(with_payloads(&case["request"], payloads)).expect("a request");
        assert_eq!(Some(request_byte_length(&request)), case["byDefault"].as_u64(), "{name}");
        for each in case["lengths"].as_array().expect("lengths") {
            let media_tokens = each["mediaTokens"].as_u64().expect("media tokens");
            let length = request_byte_length_with(&request, media_tokens);
            assert_eq!(Some(length), each["length"].as_u64(), "{name}: {media_tokens}");
        }
    }
    let runs = fixture["runs"].as_array().expect("runs");
    assert_eq!(runs.len(), 7);
    for entry in runs {
        let name = entry["name"].as_str().expect("a name");
        let described = with_payloads(&entry["run"], payloads);
        let media_tokens =
            described["agent"]["budget"]["mediaTokens"].as_u64().unwrap_or(MEDIA_TOKENS);
        let (requests, last) = run(&described);
        assert_eq!(Some(requests.len() as u64), entry["modelCalls"].as_u64(), "{name}");
        let lengths: Vec<u64> = requests
            .iter()
            .map(|request| request_byte_length_with(request, media_tokens))
            .collect();
        assert_eq!(serde_json::to_value(lengths).ok().as_ref(), Some(&entry["lengths"]), "{name}");
        assert_eq!(serde_json::to_value(last).ok().as_ref(), Some(&entry["last"]), "{name}");
    }
}
