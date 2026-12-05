// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/record-prompt-and-token-details.test.ts
//!
//! Task: see which prompt version answered, and how many tokens came from the provider's cache.
//! This page traces a run with the prompt's name and version, and a model that reports cached and
//! reasoning tokens: which spans carry them, that a zero count is not recorded, and that the agent
//! span keeps only the run's two totals.

mod support;

use futures::executor::block_on;
use lugos_core::RunOptions;
use lugos_otel::{Prompt, TraceOptions, traced_agent};
use serde_json::{Value, json};
use support::{RecordingTracer, agent_over, turn};

/// given a traced agent with the prompt it runs and a model that reports cached and reasoning
/// tokens, when a run is traced, then each chat span names the prompt and carries the non-zero
/// detail counts, and the agent span only the totals
#[test]
fn the_chat_span_names_the_prompt_and_its_token_details() {
    let reply = turn(json!([
        { "type": "text-delta", "delta": "Billing." },
        {
            "type": "finish",
            "finishReason": { "unified": "stop" },
            // As a provider adapter reports them: each detail is a part of a total.
            "usage": {
                "inputTokens": 1200, "outputTokens": 40, "cachedInputTokens": 1024,
                "cacheWriteInputTokens": 0, "reasoningTokens": 32,
            },
        },
    ]));
    let agent = agent_over::<()>("triage", "local:small-model", vec![reply], vec![], 2);
    let tracer = RecordingTracer::default();
    let mut options = TraceOptions::new(tracer.clone());
    // The name and version of the system prompt this agent was built with. Only these two are
    // recorded: never the prompt's text. A prompt needs both: `Prompt` has no default.
    options.prompt = Some(Prompt { name: "triage".to_owned(), version: "7".to_owned() });
    let traced = traced_agent(agent, options);
    block_on(traced.run("My invoice is wrong.", RunOptions::default()).expect("starts").result());

    let chat = tracer.only("chat small-model");
    let run = tracer.only("invoke_agent triage");
    for (key, value) in [
        ("gen_ai.prompt.name", json!("triage")),
        ("gen_ai.prompt.version", json!("7")),
        ("gen_ai.usage.input_tokens", json!(1200)),
        ("gen_ai.usage.output_tokens", json!(40)),
        ("gen_ai.usage.cache_read.input_tokens", json!(1024)),
        ("gen_ai.usage.reasoning.output_tokens", json!(32)),
    ] {
        assert_eq!(chat.attr(key), value, "{key}");
    }
    // A zero count is not recorded, as the conventions recommend.
    assert_eq!(chat.attr("gen_ai.usage.cache_write.input_tokens"), Value::Null);
    // The prompt is the model call's: the agent span has neither it nor the detail counts.
    assert_eq!(run.attr("gen_ai.prompt.name"), Value::Null);
    assert_eq!(run.attr("gen_ai.usage.cache_read.input_tokens"), Value::Null);
    assert_eq!(run.attr("gen_ai.usage.input_tokens"), 1200);
}
