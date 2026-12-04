// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/ask-the-user-a-question.test.ts
//!
//! Task: ask the user a question from a tool, as a static elicitation or from inside `execute`,
//! and resume the run with the user's answer.

use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, Approvals, BoxError, Budget, Effect, Elicitation, ErrorCode,
    IdGen, ModelPort, ModelRequest, ModelStreamPart, RunHandle, RunOptions, SerializedRunState,
    StopReason, Tool, ToolContext, ToolElicitation, ToolOutput, ToolSpec, define_agent,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// A scripted model: model call n streams turn n.
struct ScriptedModel {
    turns: Vec<Value>,
    calls: AtomicU64,
}

fn scripted_model(turns: Vec<Value>) -> Arc<ScriptedModel> {
    Arc::new(ScriptedModel { turns, calls: AtomicU64::new(0) })
}

impl ModelPort for ScriptedModel {
    fn id(&self) -> &str {
        "test:scripted"
    }

    fn stream(&self, _: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let call = usize::try_from(self.calls.fetch_add(1, Ordering::SeqCst)).expect("small");
        let turn = self.turns.get(call).cloned().expect("a scripted turn");
        let parts: Vec<ModelStreamPart> = serde_json::from_value(turn).expect("stream parts");
        stream::iter(parts).boxed()
    }
}

struct SequentialIds(String, AtomicU64);

fn sequential_ids(prefix: &str) -> Arc<SequentialIds> {
    Arc::new(SequentialIds(prefix.to_owned(), AtomicU64::new(0)))
}

impl IdGen for SequentialIds {
    fn next_id(&self) -> String {
        format!("{}{}", self.0, self.1.fetch_add(1, Ordering::SeqCst) + 1)
    }
}

fn call_tool(name: &str) -> Value {
    json!([
        { "type": "tool-call", "callId": "c1", "name": name, "input": "{}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])
}

fn say(text: &str) -> Value {
    json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])
}

fn results_of(run: RunHandle) -> Vec<Value> {
    let events: Vec<AgentEvent> = block_on(run.collect());
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(serde_json::to_value(result).expect("JSON")),
            _ => None,
        })
        .collect()
}

/// The question and the shape of its answer use MCP's field names; lugos does not read the
/// schema.
fn which_size() -> Elicitation {
    serde_json::from_value(json!({
        "message": "Which size do you want?",
        "requestedSchema": {
            "type": "object",
            "properties": { "size": { "type": "string", "enum": ["S", "M", "L"] } },
        },
    }))
    .expect("an elicitation")
}

/// How a tool of this file executes.
type Execute = Box<dyn Fn(ToolContext) -> ToolOutput + Send + Sync>;

/// A tool of this file: a spec, an effect, maybe a static question, and its execute.
struct Asking {
    spec: Value,
    effect: Effect,
    asks: Option<Elicitation>,
    execute: Execute,
}

impl Tool for Asking {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(self.spec.clone()).expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn elicitation(&self, _: &Value) -> Option<Elicitation> {
        self.asks.clone()
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        futures::future::ready(Ok((self.execute)(ctx))).boxed()
    }
}

fn agent_with(
    name: &str,
    model: Arc<ScriptedModel>,
    tool: Arc<dyn Tool>,
    ids: &str,
    steps: u64,
) -> Agent {
    let mut options = AgentOptions::<()>::default();
    options.name = name.to_owned();
    options.tools = vec![tool];
    if !ids.is_empty() {
        options.ids = Some(sequential_ids(ids));
    }
    define_agent(model, Budget::new(steps), options).expect("a valid agent")
}

fn approvals(answers: Value) -> Approvals {
    serde_json::from_value(answers).expect("approvals")
}

fn restore(stored: &str) -> SerializedRunState {
    serde_json::from_str(stored).expect("a stored state")
}

/// given a tool with an elicitation, when the model calls it, then execute does not run and the
/// run ends interrupted with the question; resumed with the user’s content, the tool runs once
/// with ctx.answer
#[test]
fn a_static_question_interrupts_and_the_answer_reaches_the_tool() {
    let answers = Arc::new(Mutex::new(Vec::<Option<Value>>::new()));
    let seen = Arc::clone(&answers);
    let order: Arc<dyn Tool> = Arc::new(Asking {
        spec: json!({ "name": "order_shirt", "description": "Order a shirt in the size the user picks.", "inputSchema": { "type": "object" } }),
        effect: Effect::Write,
        asks: Some(which_size()),
        execute: Box::new(move |ctx| {
            seen.lock().expect("unpoisoned").push(ctx.answer.clone());
            ToolOutput::Value(json!({ "ordered": ctx.answer }))
        }),
    });
    let shop = |model| agent_with("shop", model, Arc::clone(&order), "shop-", 3);

    let asked = shop(scripted_model(vec![call_tool("order_shirt")]))
        .run("Order me a shirt.", RunOptions::default());
    let asked = block_on(asked.expect("the run starts").result());
    assert!(answers.lock().expect("unpoisoned").is_empty());
    assert_eq!(asked.stop_reason, Some(StopReason::Interrupted));
    let state = asked.state.expect("a state");
    assert_eq!(
        serde_json::to_value(&state.approvals).expect("JSON"),
        json!([{
            "requestId": "shop-3",
            "reason": "order_shirt needs an answer",
            "call": { "callId": "c1", "name": "order_shirt", "input": "{}" },
            "effect": "write",
            "elicitation": which_size(),
        }])
    );
    let stored = serde_json::to_string(&state).expect("JSON");

    let second = scripted_model(vec![say("Your size M shirt is ordered.")]);
    let content = json!({ "size": "M" });
    let answered = approvals(json!({ "shop-3": { "answer": "approved", "content": content } }));
    let run = shop(second).resume(&restore(&stored), answered, RunOptions::default());
    let results = results_of(run.expect("the run resumes"));
    assert_eq!(*answers.lock().expect("unpoisoned"), vec![Some(content.clone())]);
    assert_eq!(
        results,
        vec![
            json!({ "callId": "c1", "name": "order_shirt", "kind": "value", "output": { "ordered": content } })
        ]
    );

    // An approval without content, or with an edited input, does not answer a question.
    let agent = shop(scripted_model(vec![]));
    for answer in [
        json!({ "shop-3": { "answer": "approved" } }),
        json!({ "shop-3": { "answer": "approved", "input": { "size": "L" } } }),
    ] {
        let refused = agent.resume(&restore(&stored), approvals(answer), RunOptions::default());
        assert_eq!(refused.err().map(|error| error.code), Some(ErrorCode::ConfigInvalid));
    }

    // A user who declines: the tool does not run and the model learns the tool call was denied.
    let declined = approvals(json!({
        "shop-3": { "answer": "denied", "reason": "changed my mind", "action": "decline" },
    }));
    let run = shop(scripted_model(vec![say("No shirt then.")])).resume(
        &restore(&stored),
        declined,
        RunOptions::default(),
    );
    let declined = results_of(run.expect("the run resumes"));
    assert_eq!(answers.lock().expect("unpoisoned").len(), 1);
    assert_eq!(
        declined,
        vec![json!({
            "callId": "c1",
            "name": "order_shirt",
            "kind": "denied",
            "output": { "code": "denied", "message": "changed my mind" },
        })]
    );
}

/// given a tool that asks from inside execute with toolElicitation and a carry, when it is
/// resumed approved, then execute runs again with ctx.answer and ctx.carry, under the same
/// idempotency key
#[test]
fn an_ask_from_execute_runs_again_with_the_answer_and_the_carry() {
    let seen = Arc::new(Mutex::new(Vec::<Value>::new()));
    let saw = Arc::clone(&seen);
    let book: Arc<dyn Tool> = Arc::new(Asking {
        spec: json!({ "name": "book_table", "description": "Book a table; the restaurant may ask for another time.", "inputSchema": { "type": "object" } }),
        effect: Effect::External,
        asks: None,
        execute: Box::new(move |ctx| {
            let mut entry = json!({ "key": ctx.idempotency_key });
            if let Some(answer) = &ctx.answer {
                entry["answer"] = answer.clone();
            }
            if let Some(carry) = &ctx.carry {
                entry["carry"] = carry.clone();
            }
            saw.lock().expect("unpoisoned").push(entry);
            match ctx.answer {
                // The remote service proposes other times; the carry keeps its hold reference.
                None => {
                    let elicitation: Elicitation = serde_json::from_value(json!({
                        "message": "19:00 is full. Is 20:30 fine?",
                        "requestedSchema": { "type": "object" },
                    }))
                    .expect("an elicitation");
                    let ask =
                        ToolElicitation::new(elicitation).with_carry(json!({ "hold": "H-77" }));
                    ToolOutput::Elicitation(ask)
                }
                Some(answer) => ToolOutput::Value(json!({ "booked": ctx.carry, "answer": answer })),
            }
        }),
    });
    let restaurant = |model| agent_with("restaurant", model, Arc::clone(&book), "r-", 3);

    let first = restaurant(scripted_model(vec![call_tool("book_table")]))
        .run("A table at 19:00.", RunOptions::default());
    let first = block_on(first.expect("the run starts").result());
    let state = first.state.expect("a state");
    assert_eq!(
        serde_json::to_value(&state.approvals).expect("JSON"),
        json!([{
            "requestId": "r-3",
            "reason": "book_table needs an answer",
            "call": { "callId": "c1", "name": "book_table", "input": "{}" },
            "effect": "external",
            "elicitation": { "message": "19:00 is full. Is 20:30 fine?", "requestedSchema": { "type": "object" } },
            "carry": { "hold": "H-77" },
        }])
    );

    let stored = serde_json::to_string(&state).expect("JSON");
    let answered = approvals(json!({ "r-3": { "answer": "approved", "content": { "ok": true } } }));
    let run = restaurant(scripted_model(vec![say("Booked for 20:30.")])).resume(
        &restore(&stored),
        answered,
        RunOptions::default(),
    );
    let results = results_of(run.expect("the run resumes"));
    assert_eq!(
        *seen.lock().expect("unpoisoned"),
        vec![
            json!({ "key": "r-1:1:0" }),
            json!({ "key": "r-1:1:0", "answer": { "ok": true }, "carry": { "hold": "H-77" } }),
        ]
    );
    assert_eq!(
        results,
        vec![json!({
            "callId": "c1",
            "name": "book_table",
            "kind": "value",
            "output": { "booked": { "hold": "H-77" }, "answer": { "ok": true } },
        })]
    );
}

/// given a plain object with the fields of an ask, when a tool returns it, then it is an ordinary
/// value: only toolElicitation asks
#[test]
fn only_a_tool_elicitation_asks() {
    // In Rust the outcome's type says it: `ToolOutput::Elicitation` asks, and a value is a value,
    // whatever its shape.
    let lookalike = json!({ "elicitation": which_size(), "carry": null });
    let returned = lookalike.clone();
    let echo: Arc<dyn Tool> = Arc::new(Asking {
        spec: json!({ "name": "echo", "description": "Return a stored form.", "inputSchema": { "type": "object" } }),
        effect: Effect::Read,
        asks: None,
        execute: Box::new(move |_| ToolOutput::Value(returned.clone())),
    });
    let model = scripted_model(vec![call_tool("echo"), say("Here it is.")]);
    let agent = agent_with("forms", model, echo, "", 2);
    let mut run = agent.run("Show the form.", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    let results: Vec<Value> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(serde_json::to_value(result).expect("JSON")),
            _ => None,
        })
        .collect();
    assert_eq!(
        results,
        vec![json!({ "callId": "c1", "name": "echo", "kind": "value", "output": lookalike })]
    );
    assert_eq!(block_on(run.result()).stop_reason, Some(StopReason::End));
}
