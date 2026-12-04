// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/ask-approval-before-a-tool-call.test.ts
//!
//! Task: make a tool call wait for a human's approval. `needs_approval` is a predicate of the
//! input and the tool context; `true` for every call is `|_, _| true`. This file stops at the
//! pause: approving and resuming a run are shown by the core's usage tests.

use futures::FutureExt;
use futures::executor::block_on;
use lugos_core::{
    AgentOptions, Budget, Effect, ModelStreamPart, RunOptions, RunResult, StopReason, ToolContext,
    ToolOutput, define_agent,
};
use lugos_testing::fake_model;
use lugos_tools::{NeedsApproval, ToolDefinition, ToolInputSchema, define_tool};
use serde::Deserialize;
use serde_json::json;
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
struct Renewal {
    copies: i64,
}

/// given a write tool whose needsApproval is true or a predicate, when the model calls it, then
/// the run pauses with an approval request only when the predicate says so
#[test]
fn approval_is_asked_only_when_the_predicate_says_so() {
    let renewed = Arc::new(Mutex::new(Vec::new()));
    let run = |needs_approval: NeedsApproval<()>, copies: i64| -> RunResult {
        let record = Arc::clone(&renewed);
        let schema = json!({ "type": "object", "properties": { "copies": { "type": "integer" } }, "required": ["copies"] });
        let mut definition = ToolDefinition::new(
            "renew_loans",
            "Renew the member’s loans.",
            ToolInputSchema::new(schema.as_object().cloned().expect("an object"), Ok),
            Effect::Write,
            move |renewal: Renewal, _ctx| {
                record.lock().expect("unpoisoned").push(renewal.copies);
                futures::future::ready(Ok(ToolOutput::Value(json!("renewed")))).boxed()
            },
        );
        definition.needs_approval = Some(needs_approval);
        let script: Vec<Vec<ModelStreamPart>> = serde_json::from_value(json!([
            [
                { "type": "tool-call", "callId": "call-1", "name": "renew_loans", "input": json!({ "copies": copies }).to_string() },
                { "type": "finish", "finishReason": { "unified": "tool-calls" } },
            ],
            [
                { "type": "text-delta", "delta": "Renewed." },
                { "type": "finish", "finishReason": { "unified": "stop" } },
            ],
        ]))
        .expect("stream parts");
        let mut options = AgentOptions::default();
        options.name = "desk".to_owned();
        options.tools = vec![define_tool(definition).expect("a valid tool")];
        let agent =
            define_agent(Arc::new(fake_model(script)), Budget::new(3), options).expect("an agent");
        block_on(agent.run("Renew my loans.", RunOptions::default()).expect("a run").result())
    };
    let above_three: NeedsApproval<()> =
        Arc::new(|input, _ctx: &ToolContext| input["copies"].as_i64().is_some_and(|n| n > 3));

    let always = run(Arc::new(|_, _| true), 1);
    assert_eq!(always.stop_reason, Some(StopReason::Interrupted));
    let approvals = always.state.expect("a state").approvals;
    assert_eq!(approvals.len(), 1);
    assert_eq!(approvals[0].call.as_ref().map(|call| call.name.as_str()), Some("renew_loans"));
    assert_eq!(approvals[0].effect, Some(Effect::Write));

    let few = run(Arc::clone(&above_three), 2);
    assert_eq!((few.stop_reason, few.output), (Some(StopReason::End), Some(json!("Renewed."))));

    let many = run(above_three, 5);
    assert_eq!(many.stop_reason, Some(StopReason::Interrupted));
    assert_eq!(*renewed.lock().expect("unpoisoned"), [2]); // only the call that needed no approval ran
}
