// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/incomplete-replies.test.ts
//!
//! Incomplete model replies (regression lugos-d9z).

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, Budget, FinishReason, ModelStreamPart, ReportedUsage, RunOptions, RunResult,
    SerializableError, StopReason, ToolCall, ToolOutput, UnifiedFinishReason, Usage, define_agent,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{ScriptedModel, settings, tool};

/// Runs one reply made of `parts` with a `lookup` tool; returns its events, tool runs and result.
fn run_reply(parts: Vec<ModelStreamPart>) -> (Vec<AgentEvent>, Vec<Value>, RunResult) {
    let executed = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&executed);
    let mut lookup = tool("lookup", move |input: Value, _| {
        seen.lock().expect("unpoisoned").push(input);
        futures::future::ready(Ok(ToolOutput::Value(json!("found")))).boxed()
    });
    lookup.spec.description = "Looks something up.".to_owned();
    let mut options = settings::<()>("cut");
    options.tools = vec![lookup.arc()];
    let model = Arc::new(ScriptedModel::new(vec![parts]));
    let agent = define_agent(model, Budget::new(3), options).expect("a valid agent");
    let mut run = agent.run("go", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    let result = block_on(run.result());
    let executed = executed.lock().expect("unpoisoned").clone();
    (events, executed, result)
}

fn finish(unified: UnifiedFinishReason) -> ModelStreamPart {
    ModelStreamPart::Finish {
        finish_reason: FinishReason { unified, raw: None },
        usage: Some(ReportedUsage {
            input_tokens: Some(7),
            output_tokens: Some(3),
            ..ReportedUsage::default()
        }),
    }
}

fn partial() -> Vec<ModelStreamPart> {
    vec![
        ModelStreamPart::TextDelta { delta: "Partial".to_owned() },
        ModelStreamPart::ToolCall(ToolCall {
            call_id: "c1".to_owned(),
            name: "lookup".to_owned(),
            input: "{}".to_owned(),
        }),
    ]
}

fn terminals(events: &[AgentEvent]) -> Vec<AgentEvent> {
    events
        .iter()
        .filter(|event| {
            matches!(event, AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. })
        })
        .cloned()
        .collect()
}

fn incomplete(message: &str) -> AgentEvent {
    AgentEvent::RunError {
        error: SerializableError {
            name: "LugosError".to_owned(),
            message: message.to_owned(),
            code: Some("model_incomplete".to_owned()),
        },
    }
}

/// given a reply whose finish reason is ${reason}, when the stream ends, then the run ends with
/// run.error model_incomplete naming the reason, the reply is charged and its tool call does not
/// run
#[test]
fn an_incomplete_finish_reason_fails_the_run() {
    for (reason, name) in [
        (UnifiedFinishReason::Length, "length"),
        (UnifiedFinishReason::ContentFilter, "content-filter"),
        (UnifiedFinishReason::Error, "error"),
        (UnifiedFinishReason::Interrupted, "interrupted"),
    ] {
        let mut parts = partial();
        parts.push(finish(reason));
        let (events, executed, result) = run_reply(parts);
        let message = format!("the model reply is incomplete (finish reason: {name})");
        assert_eq!(terminals(&events), [incomplete(&message)], "{name}");
        let charged = Usage { input_tokens: 7, output_tokens: 3, ..Usage::default() };
        assert!(events.contains(&AgentEvent::Usage { usage: charged }), "{name}");
        assert!(!events.iter().any(|event| matches!(event, AgentEvent::ToolCall { .. })));
        assert!(executed.is_empty());
        assert_eq!(result.stop_reason, None);
        assert_eq!(result.usage, charged);
    }
}

/// given a stream that ends without a finish part, when it ends, then the run ends with run.error
/// model_incomplete and the reply is charged at its worst case
#[test]
fn a_stream_without_a_finish_part_fails_the_run() {
    let (events, executed, _) = run_reply(partial());
    assert_eq!(terminals(&events), [incomplete("the model reply is incomplete (no finish part)")]);
    assert!(
        events.iter().any(|event| matches!(event, AgentEvent::Usage { usage } if usage.estimated))
    );
    assert!(executed.is_empty());
}

/// given replies that finish with stop, tool-calls or other, when they end, then the run proceeds
/// as before
#[test]
fn complete_finish_reasons_proceed() {
    for reason in [UnifiedFinishReason::Stop, UnifiedFinishReason::Other] {
        let parts = vec![ModelStreamPart::TextDelta { delta: "Done".to_owned() }, finish(reason)];
        let (_, _, result) = run_reply(parts);
        assert_eq!(result.stop_reason, Some(StopReason::End));
        assert_eq!(result.output, Some(json!("Done")));
    }
}
