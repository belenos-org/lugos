// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/acceptance/tool-usage.test.ts
//!
//! FR-CTX11 (ADR 0016, section 6): a `usage` event of the tool phase adds to the agent span's
//! totals and to no chat span. AG-UI has no Rust implementation in M15 (ADR 0018, section 2): the
//! `usage` events it maps to `lugos.usage` are checked in the run's events instead.

mod support;

use lugos_core::{AgentEvent, PartialUsage, RunOptions, ToolOutput};
use lugos_otel::{TraceOptions, traced_agent};
use serde_json::json;
use support::{RecordingTracer, agent_over, collect, reply, with};

/// FR-CTX11: given a run whose tool reports usage, traced by tracedAgent and mapped by
/// @lugos/ag-ui, when it runs, then the agent span gen_ai.usage.input_tokens and output_tokens
/// include the tool usage, no chat span does, and AG-UI emits lugos.usage for it
#[test]
fn tool_usage_counts_in_the_agent_span_only() {
    let tracer = RecordingTracer::default();
    let turns = vec![
        reply(&[], &[("call-1", "lookup", "{}")], json!({ "inputTokens": 11, "outputTokens": 3 })),
        reply(&["Found it."], &[], json!({ "inputTokens": 20, "outputTokens": 7 })),
    ];
    let lookup = with("lookup", |ctx| {
        let mut usage = PartialUsage::default();
        (usage.input_tokens, usage.output_tokens) = (Some(100), Some(40));
        ctx.report_usage(usage);
        ToolOutput::Value(json!({ "ok": true }))
    });
    let agent = traced_agent(
        agent_over::<()>("reader", "prov:mod", turns, vec![lookup], 5),
        TraceOptions::new(tracer.clone()),
    );
    let events = collect(agent.run("Find it.", RunOptions::default()).expect("the run starts"));

    let invoke = tracer.only("invoke_agent reader");
    assert_eq!(
        (invoke.attr("gen_ai.usage.input_tokens"), invoke.attr("gen_ai.usage.output_tokens")),
        (json!(131), json!(50))
    );
    let chats: Vec<_> = tracer
        .named("chat ")
        .iter()
        .map(|chat| {
            (chat.attr("gen_ai.usage.input_tokens"), chat.attr("gen_ai.usage.output_tokens"))
        })
        .collect();
    assert_eq!(chats, [(json!(11), json!(3)), (json!(20), json!(7))]);

    let usages: Vec<(u64, u64)> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Usage { usage } => Some((usage.input_tokens, usage.output_tokens)),
            _ => None,
        })
        .collect();
    assert_eq!(usages, [(11, 3), (100, 40), (20, 7)]);
}
