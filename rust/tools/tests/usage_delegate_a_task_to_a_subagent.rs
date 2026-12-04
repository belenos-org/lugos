// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/tools/test/usage/delegate-a-task-to-a-subagent.test.ts
//!
//! Task: let an agent delegate a task to a subagent with its own instructions, tools and budget.
//! The subagent runs inside one tool call: its output is the tool's value, its usage is charged to
//! the parent's budget, and its approvals surface as one question of the parent's run. Pass `ids`
//! to the child: its run id and its tools' idempotency keys then derive from the parent call's.

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{
    AgentEvent, AgentOptions, ApprovalAnswer, Approvals, BoxError, Budget, Effect, IdGen,
    ModelStreamPart, RunOptions, RunResult, SerializedRunState, StopReason, Tool, ToolContext,
    ToolOutput, ToolSpec, Usage, define_agent,
};
use lugos_testing::fake_model;
use lugos_tools::{AgentToolOptions, agent_tool};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// Refunds an order: a write tool that needs approval.
struct Refund(Arc<Mutex<Vec<String>>>);

impl Tool for Refund {
    fn spec(&self) -> ToolSpec {
        let input_schema = json!({ "type": "object" }).as_object().cloned().unwrap_or_default();
        ToolSpec {
            name: "refund".to_owned(),
            description: "Refunds an order.".to_owned(),
            input_schema,
        }
    }

    fn effect(&self) -> Effect {
        Effect::Write
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        futures::future::ready(Ok(true)).boxed()
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.0.lock().expect("unpoisoned").push("order 7".to_owned());
        futures::future::ready(Ok(ToolOutput::Value(json!("refunded")))).boxed()
    }
}

fn turns(parts: Value) -> Vec<Vec<ModelStreamPart>> {
    serde_json::from_value(parts).expect("stream parts")
}

/// given an agentTool over a billing subagent whose refund needs approval, when the parent runs,
/// is interrupted, then resumed with the refund approved, then the parent's ask holds one boolean
/// field per child request, the refund runs, the child's output is the tool's value, and the
/// child's usage is in the parent's
#[test]
fn a_subagent_runs_inside_one_tool_call() {
    let refunded = Arc::new(Mutex::new(Vec::new()));
    // The child's model is shared by its segments: it continues where it stopped.
    let child_model = Arc::new(fake_model(turns(json!([
        [
            { "type": "tool-call", "callId": "c1", "name": "refund", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 30, "outputTokens": 8 } },
        ],
        [
            { "type": "text-delta", "delta": "Order 7 refunded." },
            { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 50, "outputTokens": 4 } },
        ],
    ]))));
    let refund: Arc<dyn Tool> = Arc::new(Refund(Arc::clone(&refunded)));
    let child_events = Arc::new(Mutex::new(Vec::new()));
    let record = Arc::clone(&child_events);
    let billing = move |ids: Arc<dyn IdGen>| {
        let mut options = AgentOptions::default();
        options.name = "billing".to_owned();
        options.instructions = Some("Refund only what the task names.".to_owned());
        options.tools = vec![Arc::clone(&refund)];
        options.ids = Some(ids);
        let mut budget = Budget::new(4);
        budget.max_output_tokens = Some(500);
        define_agent(child_model.clone(), budget, options)
    };
    // The effect is required: the caller knows what the child's tools do.
    let mut delegate = AgentToolOptions::new(
        "billing",
        "Handles a billing task: refunds and invoices.",
        Effect::Write,
        billing,
    );
    // The child's events never enter the parent's stream.
    delegate.on_event = Some(Arc::new(move |event: &AgentEvent| {
        record.lock().expect("unpoisoned").push(json!(event)["type"].clone());
        Ok(())
    }));
    let mut options = AgentOptions::default();
    options.name = "support".to_owned();
    options.tools = vec![agent_tool(delegate)];
    let model = fake_model(turns(json!([
        [
            { "type": "tool-call", "callId": "p1", "name": "billing", "input": "{\"task\":\"Refund order 7.\"}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 20, "outputTokens": 5 } },
        ],
        [
            { "type": "text-delta", "delta": "Your refund is done." },
            { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 70, "outputTokens": 6 } },
        ],
    ])));
    let support = define_agent(Arc::new(model), Budget::new(4), options).expect("an agent");

    let first = block_on(
        support.run("Please refund order 7.", RunOptions::default()).expect("a run").result(),
    );
    assert_eq!(first.stop_reason, Some(StopReason::Interrupted));
    let state = first.state.clone().expect("a state");
    let ask = &state.approvals[0];
    // One boolean field per child request, described by its reason, tool and effect.
    let properties =
        ask.elicitation.as_ref().expect("a form").requested_schema["properties"].clone();
    let fields: Vec<(&String, &Value)> = properties.as_object().expect("fields").iter().collect();
    let field = json!({
        "type": "boolean",
        "title": "Approve",
        "description": "refund needs approval (tool refund, effect write)",
    });
    assert_eq!(fields.iter().map(|(_, field)| (*field).clone()).collect::<Vec<_>>(), [field]);
    assert!(refunded.lock().expect("unpoisoned").is_empty());

    // The application stores the state (the carry is server state) and resumes with the answer.
    let saved: SerializedRunState = serde_json::from_value(json!(state)).expect("a stored state");
    let content = json!({ fields[0].0.clone(): true });
    let answer = ApprovalAnswer::Approved { input: None, content: Some(content) };
    let approvals = Approvals::from([(ask.request_id.clone(), answer)]);
    let resumed = support.resume(&saved, approvals, RunOptions::default()).expect("a resume");
    let events: Vec<AgentEvent> = block_on(resumed.collect());
    let results: Vec<Value> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.output.clone()),
            _ => None,
        })
        .collect();
    let done = RunResult::from_events(&events);

    assert_eq!(*refunded.lock().expect("unpoisoned"), ["order 7"]);
    assert_eq!(results, [json!("Order 7 refunded.")]);
    assert_eq!(done.output, Some(json!("Your refund is done.")));
    // The parent's usage counts the child's two model calls with its own.
    let usage =
        |input, output| Usage { input_tokens: input, output_tokens: output, ..Usage::default() };
    assert_eq!(done.usage, usage(50 + 70, 4 + 6));
    assert_eq!(first.usage, usage(20 + 30, 5 + 8));
    assert!(child_events.lock().expect("unpoisoned").contains(&json!("interrupt")));
}
