// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/check-a-model-port-with-the-contract.test.ts
//!
//! Task: check a model adapter you wrote, or a hand-written `ModelPort`, with
//! `model_port_contract`. The cases are runner-agnostic values with a name and `run()`: register
//! each with your runner; `run()` fails with the rule the port broke. A provider over HTTP
//! records its cassettes for exactly the requests of `model_port_scenarios()`. Rust aborts a model
//! call by dropping its stream, so the contract has no abort case (divergence D-3).

mod support;

use futures::executor::block_on;
use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{
    AgentOptions, Budget, FinishReason, Message, ModelPort, ModelRequest, ModelStreamPart,
    NamedTool, ProviderData, ReportedUsage, RunOptions, StopReason, ToolCall, ToolChoice,
    UnifiedFinishReason, define_agent,
};
use lugos_testing::{
    ContractCase, ModelPortScenario, fake_model, fixed_clock, model_port_contract,
    model_port_scenarios, sequential_ids,
};
use serde_json::json;
use std::sync::Arc;
use support::{RecordingTool, failing, run_case};

/// Calls the first tool once, with the city it is asked about, then answers in text.
struct HandWritten;

impl ModelPort for HandWritten {
    fn id(&self) -> &str {
        "hand:written"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let finish = |unified, usage| ModelStreamPart::Finish {
            finish_reason: FinishReason { unified, raw: None },
            usage,
        };
        let answered =
            request.messages.iter().any(|message| matches!(message, Message::Tool { .. }));
        let parts = match request.tools.first() {
            Some(tool) if !answered => vec![
                ModelStreamPart::ProviderData(ProviderData {
                    source: "hand/written".to_owned(),
                    data: json!({ "thought": "a tool is due" }),
                }),
                ModelStreamPart::ToolCall(ToolCall {
                    call_id: "call-1".to_owned(),
                    name: tool.name.clone(),
                    input: r#"{"city":"Paris"}"#.to_owned(),
                }),
                finish(UnifiedFinishReason::ToolCalls, None),
            ],
            _ => {
                let usage = ReportedUsage { output_tokens: Some(1), ..ReportedUsage::default() };
                vec![
                    ModelStreamPart::TextDelta { delta: "pong".to_owned() },
                    finish(UnifiedFinishReason::Stop, Some(usage)),
                ]
            }
        };
        stream::iter(parts).boxed()
    }
}

fn cases() -> Vec<ContractCase> {
    model_port_contract(|_: &ModelPortScenario| HandWritten)
}

/// it(name, run)
#[test]
fn every_case_registered_as_a_test_passes() {
    // Each case is registered as a test of its own below; here, every case the contract lists.
    assert_eq!(cases().len(), 4);
    assert_eq!(failing(&cases()), Vec::<String>::new());
}

/// FR-EP3: given a ModelPort written in the test in about 20 lines, importing nothing from a
/// provider package, when modelPortContract runs on it and then an agent runs one tool call with
/// it, then every case passes and the run ends end
#[test]
fn a_hand_written_port_passes_and_runs_an_agent() {
    let cases = cases();
    assert!(cases.len() >= 4);
    assert_eq!(failing(&cases), Vec::<String>::new());

    let weather = Arc::new(RecordingTool::new(
        "get_weather",
        "Returns the current weather in a city.",
        json!({ "type": "object", "properties": { "city": { "type": "string" } } }),
        json!("sunny"),
    ));
    let mut options = AgentOptions::default();
    options.name = "a".to_owned();
    options.tools = vec![weather.clone()];
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids("id-")));
    let agent = define_agent(Arc::new(HandWritten), Budget::new(3), options).expect("valid");
    let result = block_on(
        agent.run("Weather in Paris?", RunOptions::default()).expect("the run starts").result(),
    );
    assert_eq!(*weather.inputs.lock().expect("unpoisoned"), [json!({ "city": "Paris" })]);
    assert_eq!((result.stop_reason, result.output), (Some(StopReason::End), Some(json!("pong"))));
}

/// text reply: when the stream completes, its last part is its only finish or error part
#[test]
fn text_reply_ordering() {
    let name =
        "text reply: when the stream completes, its last part is its only finish or error part";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// tool-call reply: when the stream completes, its last part is its only finish or error part
#[test]
fn tool_call_reply_ordering() {
    let name = "tool-call reply: when the stream completes, its last part is its only finish or error part";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// tool-call reply: yields a tool-call part whose input is a string, passed through unmodified
#[test]
fn tool_call_reply_input() {
    let name = "tool-call reply: yields a tool-call part whose input is a string, passed through unmodified";
    assert_eq!(run_case(&cases(), name), Ok(()));
}

/// id: is a non-empty provider:model string
#[test]
fn id_is_provider_model() {
    assert_eq!(run_case(&cases(), "id: is a non-empty provider:model string"), Ok(()));
}

/// FR-A4: given modelPortContract and its fixed scenarios, when it runs against fakeModel and
/// against a planted port that emits a part after finish, then fakeModel passes every case and
/// the planted port fails the ordering case
#[test]
fn fake_model_passes_and_a_part_after_finish_fails() {
    let names: Vec<String> =
        model_port_scenarios().into_iter().map(|scenario| scenario.name).collect();
    assert_eq!(names, ["text reply", "tool-call reply"]);
    let scripted = model_port_contract(|scenario: &ModelPortScenario| {
        fake_model(vec![scenario.reply.clone()])
    });
    assert_eq!(failing(&scripted), Vec::<String>::new());

    let late = failing(&model_port_contract(|scenario: &ModelPortScenario| {
        let late = ModelStreamPart::TextDelta { delta: "late".to_owned() };
        fake_model(vec![[scenario.reply.clone(), vec![late]].concat()])
            .with_id("planted:after-finish")
    }));
    assert!(!late.is_empty());
    assert!(
        late.iter().all(|name| name.contains("its last part is its only finish or error part")),
        "{late:?}"
    );
}

/// given the scenarios, when a provider records its cassettes, then each gives a request without
/// a signal and a reply that passes every case; the tool-call reply thinks first
#[test]
fn the_scenarios_requests_and_replies() {
    let scenarios = model_port_scenarios();
    let [text, tool] = &scenarios[..] else { panic!("two scenarios") };
    assert_eq!(text.request.tools, []);
    let forced = ToolChoice::Tool(NamedTool { name: "get_weather".to_owned() });
    assert_eq!(tool.request.tool_choice, forced);
    // The forced tool is the one the request offers.
    let offered: Vec<&str> =
        tool.request.tools.iter().map(|offered| offered.name.as_str()).collect();
    assert_eq!(offered, ["get_weather"]);
    let kinds: Vec<&str> = tool
        .reply
        .iter()
        .map(|part| match part {
            ModelStreamPart::ProviderData(_) => "provider-data",
            ModelStreamPart::ToolCall(_) => "tool-call",
            ModelStreamPart::Finish { .. } => "finish",
            _ => "other",
        })
        .collect();
    assert_eq!(kinds, ["provider-data", "tool-call", "finish"]);
    // A Rust model request carries no signal: dropping the stream aborts the model call.
    for scenario in &scenarios {
        let request = serde_json::to_value(&scenario.request).expect("serializable");
        assert!(request.get("signal").is_none());
    }
}
