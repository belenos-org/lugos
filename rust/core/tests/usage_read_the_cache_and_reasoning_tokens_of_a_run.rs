// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/read-the-cache-and-reasoning-tokens-of-a-run.test.ts
//!
//! Task: read how many input tokens a provider served from its prompt cache, wrote to it, and how
//! many output tokens the model spent on reasoning, per model call and over a run, and sum usages
//! across runs with `Usage::add`. The detail counts are subsets of the totals, absent when the
//! provider does not report them; budgets read only the totals.

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt, future};
use lugos_core::{
    AgentEvent, AgentOptions, Budget, FinishReason, ModelStreamPart, ReportedUsage, RunOptions,
    ToolCall, ToolOutput, UnifiedFinishReason, Usage, define_agent,
};
use serde_json::json;
use std::sync::Arc;
use support::{ScriptedModel, tool};

fn finish(unified: UnifiedFinishReason, usage: ReportedUsage) -> ModelStreamPart {
    ModelStreamPart::Finish {
        finish_reason: FinishReason { unified, raw: None },
        usage: Some(usage),
    }
}

/// given a provider that reports cached, cache-write and reasoning tokens on one model call and
/// none on the next, when the run ends, then each usage event carries what its model call
/// reported, the run total sums the details it saw, and addUsage sums two runs
#[test]
fn cache_and_reasoning_tokens_per_model_call_and_per_run() {
    let detailed = ReportedUsage {
        input_tokens: Some(1200),
        output_tokens: Some(40),
        cached_input_tokens: Some(1000),
        cache_write_input_tokens: Some(150),
        reasoning_tokens: Some(25),
    };
    let model = Arc::new(ScriptedModel::new(vec![
        vec![
            ModelStreamPart::ToolCall(ToolCall {
                call_id: "c1".to_owned(),
                name: "lookup".to_owned(),
                input: "{}".to_owned(),
            }),
            finish(UnifiedFinishReason::ToolCalls, detailed),
        ],
        vec![
            ModelStreamPart::TextDelta { delta: "Your order has shipped.".to_owned() },
            // This model call reports only the totals: its details are unknown, not zero.
            finish(
                UnifiedFinishReason::Stop,
                ReportedUsage {
                    input_tokens: Some(1300),
                    output_tokens: Some(8),
                    ..ReportedUsage::default()
                },
            ),
        ],
    ]));
    let mut lookup = tool("lookup", |_, _| {
        future::ready(Ok(ToolOutput::Value(json!({ "status": "shipped" })))).boxed()
    });
    lookup.spec.description = "Look up an order.".to_owned();
    let mut options = AgentOptions::<()>::default();
    options.name = "support".to_owned();
    options.tools = vec![lookup.arc()];
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");

    let mut run = agent.run("Where is my order?", RunOptions::default()).expect("the run starts");
    let per_call: Vec<Usage> = block_on((&mut run).collect::<Vec<AgentEvent>>())
        .into_iter()
        .filter_map(|event| match event {
            AgentEvent::Usage { usage } => Some(usage),
            _ => None,
        })
        .collect();
    let result = block_on(run.result());

    let totals =
        |input, output| Usage { input_tokens: input, output_tokens: output, ..Usage::default() };
    assert_eq!(
        per_call,
        [
            Usage {
                cached_input_tokens: Some(1000),
                cache_write_input_tokens: Some(150),
                reasoning_tokens: Some(25),
                ..totals(1200, 40)
            },
            totals(1300, 8),
        ]
    );
    // A sum over model calls of which only some report a detail is a lower bound of that detail.
    assert_eq!(
        result.usage,
        Usage {
            cached_input_tokens: Some(1000),
            cache_write_input_tokens: Some(150),
            reasoning_tokens: Some(25),
            ..totals(2500, 48)
        }
    );
    // The share of input served from the cache is the caller's to compute, as prices are.
    #[allow(clippy::cast_precision_loss)] // small counts
    let share =
        result.usage.cached_input_tokens.unwrap_or(0) as f64 / result.usage.input_tokens as f64;
    assert!((share - 0.4).abs() < f64::EPSILON);

    // Summing usages, for instance across a conversation's runs: a detail is kept when either
    // side has it, and the totals add up as usual.
    let total = result.usage.add(&Usage { reasoning_tokens: Some(5), ..totals(100, 10) });
    assert_eq!(
        total,
        Usage {
            cached_input_tokens: Some(1000),
            cache_write_input_tokens: Some(150),
            reasoning_tokens: Some(30),
            ..totals(2600, 58)
        }
    );
    assert_eq!(totals(1, 2).add(&totals(3, 4)), totals(4, 6));
}
