// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/trace-agent-runs.test.ts
//!
//! Task: trace an agent's runs with your own OpenTelemetry tracer. Implement `Tracer` and `Span`
//! over your tracer (the recording tracer of these tests is one), wrap the agent with
//! `traced_agent`, and run the traced agent. This page shows the span tree, how a model id becomes
//! the provider and model attributes, nesting under your own span, and the mistake that gives no
//! span at all.

mod support;

use futures::executor::block_on;
use lugos_core::{RunOptions, StopReason};
use lugos_otel::{GEN_AI_SEMCONV, Span, SpanKind, TraceOptions, traced_agent};
use lugos_testing::fixed_clock;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{RecordingTracer, agent_over, agent_with, returning, turn};

/// given an agent wrapped with tracedAgent and my tracer, when a run calls a tool then answers,
/// then one invoke_agent span parents a CLIENT chat span per model call and an execute_tool span
/// per tool call, timed by my clock
#[test]
fn a_run_gives_one_agent_span_parenting_its_chat_and_tool_spans() {
    // The application's own tracer; in production, one over your tracing backend's provider.
    let tracer = RecordingTracer::default();
    let turns = vec![
        turn(json!([
            { "type": "tool-call", "callId": "c1", "name": "lookup_order", "input": "{\"id\":\"A-1\"}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 80, "outputTokens": 12 } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "Order A-1 " },
            { "type": "text-delta", "delta": "has shipped." },
            { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 110, "outputTokens": 7 } },
        ])),
    ];
    // A model id is `<provider>:<model>`, split on its first ':' only.
    let lookup = returning("lookup_order", json!({ "status": "shipped" }));
    let agent = agent_over::<()>("support", "local:small-model:3b", turns, vec![lookup], 4);
    let start = 1_767_225_600_000; // 2026-01-01T00:00:00Z
    let mut options = TraceOptions::new(tracer.clone());
    options.clock = Some(Arc::new(fixed_clock(start, 250))); // leave it out in production: the system time
    let traced = traced_agent(agent, options);
    assert_eq!(traced.name(), "support");

    let result = block_on(
        traced.run("Where is order A-1?", RunOptions::default()).expect("starts").result(),
    );
    assert_eq!(result.stop_reason, Some(StopReason::End));

    // Children end first, the agent span last.
    let ended: Vec<String> = tracer.finished().into_iter().map(|span| span.name).collect();
    assert_eq!(
        ended,
        [
            "chat small-model:3b",
            "execute_tool lookup_order",
            "chat small-model:3b",
            "invoke_agent support"
        ]
    );
    let run = tracer.only("invoke_agent support");
    let chats = tracer.named("chat ");
    let (first_chat, second_chat) = (&chats[0], &chats[1]);
    let tool = tracer.only("execute_tool lookup_order");

    assert_eq!(run.kind, SpanKind::Internal);
    assert_eq!(run.parent, None); // a root span, without the `parent` option
    for child in [first_chat, &tool, second_chat] {
        assert_eq!(child.parent.as_ref(), Some(&run.id));
    }
    for (key, value) in [
        ("gen_ai.operation.name", json!("invoke_agent")),
        ("gen_ai.agent.name", json!("support")),
        ("gen_ai.request.model", json!("small-model:3b")),
        ("gen_ai.usage.input_tokens", json!(190)), // the run's totals
        ("gen_ai.usage.output_tokens", json!(19)),
        ("lugos.stop_reason", json!("end")),
    ] {
        assert_eq!(run.attr(key), value, "{key}");
    }
    assert!(run.attr("lugos.run.id").is_string());

    assert_eq!(first_chat.kind, SpanKind::Client);
    for (key, value) in [
        ("gen_ai.operation.name", json!("chat")),
        ("gen_ai.provider.name", json!("local")),
        ("gen_ai.request.model", json!("small-model:3b")),
        ("gen_ai.request.stream", json!(true)),
        ("gen_ai.agent.name", json!("support")),
        ("lugos.step", json!(1)),
        ("gen_ai.usage.input_tokens", json!(80)), // this model call's usage
        ("gen_ai.usage.output_tokens", json!(12)),
    ] {
        assert_eq!(first_chat.attr(key), value, "{key}");
    }
    assert_eq!(first_chat.attr("lugos.stop_reason"), Value::Null);
    // In seconds, from the step's start to its first text chunk: one clock tick.
    assert_eq!(second_chat.attr("lugos.step"), 2);
    assert_eq!(second_chat.attr("gen_ai.response.time_to_first_chunk"), 0.25);
    assert_eq!(second_chat.attr("gen_ai.usage.input_tokens"), 110);

    assert_eq!(tool.kind, SpanKind::Internal);
    for (key, value) in [
        ("gen_ai.operation.name", "execute_tool"),
        ("gen_ai.tool.name", "lookup_order"),
        ("gen_ai.tool.call.id", "c1"),
        ("gen_ai.tool.type", "function"),
        ("gen_ai.agent.name", "support"),
    ] {
        assert_eq!(tool.attr(key), value, "{key}");
    }
    // Times are your clock's readings in milliseconds since the Unix epoch. The clock reads once
    // per event, 250 ms apart: the run starts at its first reading, and the first chat span runs
    // from its step's start (+250 ms) to the step's usage (+500 ms).
    assert_eq!(run.start, start);
    assert_eq!((first_chat.start, first_chat.end), (start + 250, Some(start + 500)));
    assert_eq!(GEN_AI_SEMCONV, "v0.1.0"); // the conventions' version these attributes follow
}

/// given my request span as parent and a model that reports no usage, when the traced run ends,
/// then the agent span is a child of my span and the chat span holds no token count, since the
/// count is an estimate
#[test]
fn a_run_nests_under_my_span_and_records_no_estimated_count() {
    let tracer = RecordingTracer::default();
    let hello = turn(json!([
        { "type": "text-delta", "delta": "Hello." },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]));
    // An id without ':' is both the provider and the model.
    let agent = agent_over::<()>("support", "local", vec![hello], vec![], 1);

    // lugos never reads an active context: pass the parent explicitly.
    let (mut request, parent) = tracer.start_own("POST /chat");
    let mut options = TraceOptions::new(tracer.clone());
    options.parent = Some(parent);
    let result = block_on(
        traced_agent(agent, options).run("Hi", RunOptions::default()).expect("starts").result(),
    );
    request.end(0);

    assert!(result.usage.estimated);
    let (run, chat, request) =
        (tracer.only("invoke_agent support"), tracer.only("chat local"), tracer.only("POST /chat"));
    assert_eq!(run.parent, Some(request.id));
    assert_eq!(run.trace, request.trace);
    assert_eq!(
        (chat.attr("gen_ai.provider.name"), chat.attr("gen_ai.request.model")),
        (json!("local"), json!("local"))
    );
    assert_eq!(chat.attr("gen_ai.usage.input_tokens"), Value::Null);
    assert_eq!(chat.attr("gen_ai.usage.output_tokens"), Value::Null);
    // The run's totals still count the estimate.
    assert_eq!(run.attr("gen_ai.usage.input_tokens"), json!(result.usage.input_tokens));
}

/// given an agent wrapped with tracedAgent, when the application runs the inner agent instead,
/// then no span is recorded, even with a tracer provider registered globally
#[test]
fn running_the_inner_agent_records_nothing() {
    let tracer = RecordingTracer::default();
    let hello = || {
        vec![turn(json!([
            { "type": "text-delta", "delta": "Hello." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ]))]
    };
    let agent = agent_with::<()>("support", "fake:model", [hello(), hello()].concat(), 1, |_| {});
    // Rust has no global tracer provider: the tracer is the one the traced agent was given, and
    // `TraceOptions::new` cannot be called without it.
    let traced = traced_agent(agent.clone(), TraceOptions::new(tracer.clone()));
    block_on(agent.run("Hi", RunOptions::default()).expect("starts").result()); // the mistake: the inner agent
    assert!(tracer.spans().is_empty());

    block_on(traced.run("Hi", RunOptions::default()).expect("starts").result());
    let ended: Vec<String> = tracer.finished().into_iter().map(|span| span.name).collect();
    assert_eq!(ended, ["chat model", "invoke_agent support"]);
}
