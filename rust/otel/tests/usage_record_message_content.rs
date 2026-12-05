// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/record-message-content.test.ts
//!
//! Task: record message content in spans, for a tracing backend allowed to hold it. Content is off
//! by default: spans then hold no input, output, tool arguments or tool results. With
//! `Content::Span`, the agent span holds the run's input and output and each tool span the tool
//! call's arguments and result. This page shows a structured output, and what is never recorded:
//! system instructions, error messages and provider data.

mod support;

use futures::executor::block_on;
use lugos_core::{
    OutputSchema, RunOptions, RunResult, StopReason, ToolError, ToolErrorCode, ToolOutput,
};
use lugos_otel::{Content, TraceOptions, traced_agent};
use serde::Deserialize;
use serde_json::{Value, json};
use support::conventions::CONTENT_KEYS;
use support::{Recorded, RecordingTracer, agent_with, returning, turn, with};

#[derive(Debug, Deserialize, PartialEq)]
struct Answer {
    status: String,
}

/// Runs the support agent traced with `content`, and returns its result and its spans.
fn support_run(content: Option<Content>) -> (RunResult, Vec<Recorded>) {
    let turns = vec![
        turn(json!([
            { "type": "tool-call", "callId": "c1", "name": "lookup_order", "input": "{\"id\":\"A-1\"}" },
            { "type": "tool-call", "callId": "c2", "name": "audit", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "{\"status\":" },
            { "type": "text-delta", "delta": "\"shipped\"}" },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])),
    ];
    let audit = with::<()>("audit", |_| {
        ToolOutput::Error(ToolError::new(
            ToolErrorCode::ToolFailed,
            "audit log of user u-1 is down",
        ))
    });
    let agent = agent_with("support", "fake:model", turns, 4, |options| {
        options.instructions = Some("Answer in JSON. Internal policy P-7.".to_owned());
        options.tools = vec![returning("lookup_order", json!({ "found": "shipped" })), audit];
        let schema = json!({ "type": "object", "properties": { "status": { "type": "string" } }, "required": ["status"] });
        options.output =
            Some(OutputSchema::of::<Answer>(schema.as_object().cloned().unwrap_or_default()));
    });
    let tracer = RecordingTracer::default();
    let mut options = TraceOptions::new(tracer.clone());
    // Leave `content` alone, or set it to `Content::None`, to record no content: the default.
    if let Some(content) = content {
        options.content = content;
    }
    let result = block_on(
        traced_agent(agent, options)
            .run("Where is order A-1?", RunOptions::default())
            .expect("starts")
            .result(),
    );
    (result, tracer.spans())
}

/// Every text a span exposes: its attributes and its status.
fn texts(spans: &[Recorded]) -> String {
    let all: Vec<Value> = spans.iter().map(Recorded::json).collect();
    serde_json::to_string(&all).expect("JSON")
}

/// FR-OT4: given an agent with a structured output traced with the default options, then with
/// content 'span', when each run ends, then by default no span holds a content attribute nor any
/// of the run's text; with 'span' the agent span records the input and the output as its JSON text
/// and the tool span the parsed arguments and the result, and never the instructions nor an error
/// message
#[test]
fn content_is_recorded_only_on_request() {
    // By default: the spans' shape and outcomes, never the conversation.
    for content in [None, Some(Content::None)] {
        let (_, quiet) = support_run(content);
        assert_eq!(quiet.len(), 5);
        for span in &quiet {
            for key in CONTENT_KEYS {
                assert_eq!(span.attr(key), Value::Null);
            }
        }
        for text in ["Where is order", "A-1", "shipped", "P-7", "u-1"] {
            assert!(!texts(&quiet).contains(text), "{text}");
        }
    }

    // With content: Span.
    let (result, spans) = support_run(Some(Content::Span));
    let typed: Answer =
        serde_json::from_value(result.output.unwrap_or_default()).expect("the answer");
    assert_eq!(typed, Answer { status: "shipped".to_owned() });
    let named =
        |name: &str| spans.iter().find(|span| span.name == name).cloned().expect("the span");
    let run = named("invoke_agent support");
    let input = json!([{ "role": "user", "parts": [{ "type": "text", "content": "Where is order A-1?" }] }]);
    assert_eq!(run.attr("gen_ai.input.messages"), input);
    // A structured output is recorded as its JSON text.
    let output = json!([{ "role": "assistant", "parts": [{ "type": "text", "content": "{\"status\":\"shipped\"}" }] }]);
    assert_eq!(run.attr("gen_ai.output.messages"), output);
    let lookup = named("execute_tool lookup_order");
    assert_eq!(lookup.attr("gen_ai.tool.call.arguments"), json!({ "id": "A-1" })); // parsed, not the model's raw text
    assert_eq!(lookup.attr("gen_ai.tool.call.result"), json!({ "found": "shipped" }));
    assert_eq!(named("execute_tool audit").attr("error.type"), "tool_failed");
    // The structured answer streams as text: its time to first chunk is recorded.
    let answering =
        spans.iter().find(|span| span.name == "chat model" && span.attr("lugos.step") == 2);
    assert!(
        answering
            .expect("the answering chat span")
            .attr("gen_ai.response.time_to_first_chunk")
            .is_number()
    );

    let all = texts(&spans);
    assert!(!all.contains("gen_ai.system_instructions"));
    assert!(!all.contains("Internal policy P-7"));
    assert!(!all.contains("u-1")); // error messages may hold personal data
}

/// FR-PD4: given a model reply holding provider data, such as a signed thinking block, kept in the
/// run's history and traced with content 'span', when the run ends, then no span attribute or span
/// event holds the provider data
#[test]
fn provider_data_is_never_recorded() {
    let turns = vec![
        turn(json!([
            // A provider's opaque data, such as a signed thinking block, kept in the run's history.
            { "type": "provider-data", "source": "s/p:m", "data": { "sig": "SIG-PROVIDER-DATA-5c1e" } },
            { "type": "text-delta", "delta": "Looking." },
            { "type": "tool-call", "callId": "c1", "name": "lookup_order", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "Done." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])),
    ];
    let agent = agent_with::<()>("support", "fake:model", turns, 4, |options| {
        options.tools = vec![returning("lookup_order", json!({ "ok": true }))];
    });
    let tracer = RecordingTracer::default();
    let mut options = TraceOptions::new(tracer.clone());
    options.content = Content::Span;
    let result = block_on(
        traced_agent(agent, options)
            .run("Question", RunOptions::default())
            .expect("starts")
            .result(),
    );
    assert_eq!(result.stop_reason, Some(StopReason::End));
    let spans = tracer.spans();
    assert_eq!(spans.len(), 4);
    // The recording tracer has no span events: lugos adds none.
    assert!(!texts(&spans).contains("SIG-PROVIDER-DATA-5c1e"));
}
