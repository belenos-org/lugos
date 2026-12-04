// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/approve-a-tool-call-and-resume.test.ts
//!
//! Task: let a human approve, edit or deny a tool call before it runs. The run stops with
//! interrupted and hands back a JSON state; the application stores it, asks the human, and resumes
//! the run later, possibly in another process, with one answer per approval request.

use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, ApprovalAnswer, ApprovalRequest, Approvals, BoxError, Budget,
    Decision, Effect, ErrorCode, IdGen, Middleware, ModelPort, ModelRequest, ModelStreamPart,
    RunHandle, RunOptions, RunResult, SerializedRunState, StopReason, Tool, ToolContext,
    ToolOutput, ToolSpec, define_agent,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// A scripted model: model call n streams turn n and keeps the request it received.
struct ScriptedModel {
    turns: Vec<Value>,
    requests: Mutex<Vec<ModelRequest>>,
}

fn scripted_model(turns: Vec<Value>) -> Arc<ScriptedModel> {
    Arc::new(ScriptedModel { turns, requests: Mutex::new(Vec::new()) })
}

impl ScriptedModel {
    fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().expect("unpoisoned").clone()
    }
}

impl ModelPort for ScriptedModel {
    fn id(&self) -> &str {
        "test:scripted"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut requests = self.requests.lock().expect("unpoisoned");
        requests.push(request);
        let turn = self.turns.get(requests.len() - 1).cloned().expect("a scripted turn");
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

fn say(text: &str) -> Value {
    json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])
}

/// The transfers made, shared by the tool and the test.
type Sent = Arc<Mutex<Vec<Value>>>;

/// Transfers money. Large transfers need a human; small ones run at once.
struct Transfer {
    sent: Sent,
}

impl Tool for Transfer {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({
            "name": "transfer",
            "description": "Transfer money to an account.",
            "inputSchema": {
                "type": "object",
                "properties": { "to": { "type": "string" }, "amount": { "type": "number" } },
                "required": ["to", "amount"],
            },
        }))
        .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::External
    }

    /// The validator normalises the amount: models often write "2,500" for 2500.
    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        let amount = match &input["amount"] {
            Value::String(text) => text.replace(',', "").parse::<f64>().ok(),
            amount => amount.as_f64(),
        };
        match (input.get("to"), amount) {
            // A whole amount stays an integer in JSON, as the model wrote it.
            #[allow(clippy::cast_possible_truncation)]
            (Some(Value::String(to)), Some(amount)) if amount.fract() == 0.0 => {
                Ok(json!({ "to": to, "amount": amount as i64 }))
            }
            (Some(Value::String(to)), Some(amount)) => Ok(json!({ "to": to, "amount": amount })),
            _ => Err(vec!["not a transfer".to_owned()]),
        }
    }

    /// The predicate sees the validated input.
    fn needs_approval<'a>(
        &'a self,
        input: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        let large = input["amount"].as_f64().is_some_and(|amount| amount >= 1000.0);
        futures::future::ready(Ok(large)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.sent.lock().expect("unpoisoned").push(input.clone());
        let output = json!({ "transferred": input["amount"], "to": input["to"] });
        futures::future::ready(Ok(ToolOutput::Value(output))).boxed()
    }
}

/// A tool of fixed spec, effect, approval and value.
struct Fixed {
    spec: Value,
    effect: Effect,
    approval: bool,
    value: Value,
}

impl Tool for Fixed {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(self.spec.clone()).expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        futures::future::ready(Ok(self.approval)).boxed()
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        futures::future::ready(Ok(ToolOutput::Value(self.value.clone()))).boxed()
    }
}

fn balance() -> Arc<dyn Tool> {
    Arc::new(Fixed {
        spec: json!({ "name": "balance", "description": "Read the account balance.", "inputSchema": { "type": "object" } }),
        effect: Effect::Read,
        approval: false,
        value: json!({ "balance": 5000 }),
    })
}

/// The model asks for a balance and a large transfer in one reply, then answers.
fn transfer_reply() -> Value {
    json!([
        { "type": "tool-call", "callId": "c1", "name": "balance", "input": "{}" },
        { "type": "tool-call", "callId": "c2", "name": "transfer", "input": r#"{"to":"ACME","amount":"2,500"}"# },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])
}

/// `ids` is per process: a resumed run in another process draws other ids, but keeps its run id.
fn banker(model: Arc<ScriptedModel>, process: &str, sent: &Sent) -> Agent {
    let mut options = AgentOptions::<()>::default();
    options.name = "banker".to_owned();
    options.tools = vec![balance(), Arc::new(Transfer { sent: Arc::clone(sent) })];
    options.ids = Some(sequential_ids(process));
    define_agent(model, Budget::new(4), options).expect("a valid agent")
}

fn drain(mut run: RunHandle) -> (Vec<AgentEvent>, RunResult) {
    let events = block_on(run.by_ref().collect());
    (events, block_on(run.result()))
}

/// Runs until the interrupt and returns what the application stores: the state, as JSON text.
fn interrupted_run(sent: &Sent) -> (Vec<AgentEvent>, RunResult, String) {
    let first = scripted_model(vec![transfer_reply()]);
    let run = banker(first, "bank-", sent).run("Pay ACME 2500.", RunOptions::default());
    let (events, result) = drain(run.expect("the run starts"));
    let stored = serde_json::to_string(&result.state).expect("a JSON state");
    (events, result, stored)
}

fn restore(stored: &str) -> SerializedRunState {
    serde_json::from_str(stored).expect("a stored state")
}

fn approvals(answers: Value) -> Approvals {
    serde_json::from_value(answers).expect("approvals")
}

fn to_json<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("a JSON form")
}

/// given a transfer whose amount needs approval, called with a balance read, when the model calls
/// both, then the balance is read, the transfer waits, and the run ends interrupted with a JSON
/// state
#[test]
fn the_transfer_waits_and_the_run_ends_interrupted_with_a_json_state() {
    let sent = Sent::default();
    let (events, result, _) = interrupted_run(&sent);

    let request: ApprovalRequest = serde_json::from_value(json!({
        "requestId": "bank-3",
        "reason": "transfer needs approval",
        "call": { "callId": "c2", "name": "transfer", "input": r#"{"to":"ACME","amount":"2,500"}"# },
        "effect": "external",
    }))
    .expect("a request");
    assert!(sent.lock().expect("unpoisoned").is_empty());
    let results = events.iter().filter(|event| matches!(event, AgentEvent::ToolResult { .. }));
    assert_eq!(results.count(), 1);
    assert_eq!(result.stop_reason, Some(StopReason::Interrupted));
    let state = result.state.expect("an interrupted run has a state");
    let stored = to_json(&state);
    assert_eq!(stored["version"], json!(1));
    assert_eq!(stored["runId"], json!("bank-1"));
    assert_eq!(stored["agent"], json!("banker"));
    assert_eq!(stored["step"], json!(1));
    assert_eq!(state.approvals, vec![request.clone()]);
    assert_eq!(stored["pendingToolCalls"][0]["callId"], json!("c2"));
    assert_eq!(stored["pendingToolCalls"][0]["name"], json!("transfer"));
    assert_eq!(
        stored["toolResults"],
        json!([{ "callId": "c1", "name": "balance", "kind": "value", "output": { "balance": 5000 } }])
    );
    let tail = &events[events.len() - 2..];
    assert_eq!(tail[0], AgentEvent::Interrupt { request, state: Box::new(state) });
    assert_eq!(to_json(&tail[1])["stopReason"], json!("interrupted"));
}

/// given the stored state and an approved answer, when a new agent instance resumes it, then the
/// run keeps its run id, the transfer runs once and the run ends with the answer
#[test]
fn a_new_agent_instance_resumes_the_stored_state() {
    let sent = Sent::default();
    let (_, _, stored) = interrupted_run(&sent);
    let state = restore(&stored);
    let second = scripted_model(vec![say("Paid ACME 2500.")]);
    let approved = ApprovalAnswer::Approved { input: None, content: None };
    let answers: Approvals = [("bank-3".to_owned(), approved)].into_iter().collect();

    let agent = banker(second.clone(), "other-process-", &sent);
    let run = agent.resume(&state, answers, RunOptions::default()).expect("the run resumes");
    let (events, result) = drain(run);

    assert_eq!(
        to_json(&events[0]),
        json!({ "type": "run.started", "runId": "bank-1", "agent": "banker", "model": "test:scripted" })
    );
    assert_eq!(*sent.lock().expect("unpoisoned"), vec![json!({ "to": "ACME", "amount": 2500 })]);
    assert_eq!(
        to_json(&second.requests()[0].messages.last()),
        json!({
            "role": "tool",
            "content": [
                { "type": "tool-result", "callId": "c1", "name": "balance", "kind": "value", "output": { "balance": 5000 } },
                { "type": "tool-result", "callId": "c2", "name": "transfer", "kind": "value", "output": { "transferred": 2500, "to": "ACME" } },
            ],
        })
    );
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!("Paid ACME 2500.")));
}

/// given an approved answer with an edited input, when the run resumes, then the tool runs with
/// the edit and the model receives { editedInput, output }
#[test]
fn an_edited_input_runs_and_the_model_receives_both() {
    let sent = Sent::default();
    let (_, _, stored) = interrupted_run(&sent);
    let second = scripted_model(vec![say("Paid ACME 1000.")]);
    let edited_input = json!({ "to": "ACME", "amount": 1000 });

    let answers = approvals(json!({ "bank-3": { "answer": "approved", "input": edited_input } }));
    let agent = banker(second.clone(), "bank-", &sent);
    let run = agent.resume(&restore(&stored), answers, RunOptions::default());
    block_on(run.expect("the run resumes").result());

    assert_eq!(*sent.lock().expect("unpoisoned"), vec![json!({ "to": "ACME", "amount": 1000 })]);
    let results = to_json(&second.requests()[0].messages.last());
    assert_eq!(results["role"], json!("tool"));
    assert_eq!(results["content"][1]["callId"], json!("c2"));
    assert_eq!(results["content"][1]["kind"], json!("value"));
    assert_eq!(
        results["content"][1]["output"],
        json!({ "editedInput": edited_input, "output": { "transferred": 1000, "to": "ACME" } })
    );
}

/// given a denied answer with a reason, when the run resumes, then the transfer does not run and
/// the model receives a denied result with that reason
#[test]
fn a_denied_answer_sends_its_reason_to_the_model() {
    let sent = Sent::default();
    let (_, _, stored) = interrupted_run(&sent);
    let second = scripted_model(vec![say("The transfer was refused.")]);

    let answers =
        approvals(json!({ "bank-3": { "answer": "denied", "reason": "over the monthly limit" } }));
    let agent = banker(second, "bank-", &sent);
    let run = agent.resume(&restore(&stored), answers, RunOptions::default());
    let (events, result) = drain(run.expect("the run resumes"));
    let results: Vec<Value> = events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(to_json(result)),
            _ => None,
        })
        .collect();

    assert!(sent.lock().expect("unpoisoned").is_empty());
    assert_eq!(
        results,
        vec![json!({
            "callId": "c2",
            "name": "transfer",
            "kind": "denied",
            "output": { "code": "denied", "message": "over the monthly limit" },
        })]
    );
    assert_eq!(result.stop_reason, Some(StopReason::End));
}

/// given a resume without an answer to every request, of another state version, or with an input,
/// when run is called, then it throws LugosConfigError before anything runs
#[test]
fn an_unfit_resume_is_refused_before_anything_runs() {
    let sent = Sent::default();
    let (_, _, stored) = interrupted_run(&sent);
    let state = restore(&stored);
    let agent = banker(scripted_model(vec![]), "bank-", &sent);
    let refused = |state: &SerializedRunState, answers: Value| {
        let resumed = agent.resume(state, approvals(answers), RunOptions::default());
        resumed.err().map(|error| error.code)
    };

    assert_eq!(refused(&state, json!({})), Some(ErrorCode::ConfigInvalid));
    let declined = json!({ "bank-3": { "answer": "denied", "action": "decline" } });
    assert_eq!(refused(&state, declined), Some(ErrorCode::ConfigInvalid));
    let mut other = state.clone();
    other.version = 2;
    let approved = json!({ "bank-3": { "answer": "approved" } });
    assert_eq!(refused(&other, approved), Some(ErrorCode::ConfigInvalid));
    // A resume with an input, or a run with neither input nor state, does not compile in Rust:
    // `run` takes an input and `resume` a state.
    assert!(sent.lock().expect("unpoisoned").is_empty());
}

/// given a run interrupted after it used its steps and tokens, when it resumes, then the limits
/// count what the first part used: a resume cannot bypass the budget
#[test]
fn a_resume_cannot_bypass_the_budget() {
    let send = || -> Arc<dyn Tool> {
        Arc::new(Fixed {
            spec: json!({ "name": "send", "description": "Send a payment.", "inputSchema": { "type": "object" } }),
            effect: Effect::External,
            approval: true,
            value: json!("sent"),
        })
    };
    let spend = |output_tokens: u64| {
        json!([
            { "type": "tool-call", "callId": "c1", "name": "send", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": output_tokens } },
        ])
    };
    let across = |spent: u64, max_steps: u64| {
        let mut budget = Budget::new(max_steps);
        budget.max_output_tokens = Some(10);
        let mut options = AgentOptions::<()>::default();
        options.name = "payer".to_owned();
        options.tools = vec![send()];
        options.ids = Some(sequential_ids("pay-"));
        let first = define_agent(scripted_model(vec![spend(spent)]), budget, options)
            .expect("a valid agent");
        let first =
            block_on(first.run("Pay.", RunOptions::default()).expect("the run starts").result());
        let second = scripted_model(vec![say("Paid.")]);
        let seen = Arc::new(Mutex::new(Vec::new()));
        let watched = Arc::clone(&seen);
        let mut watch = Middleware::default();
        watch.before_model = Some(Arc::new(move |ctx: lugos_core::StepContext| {
            watched.lock().expect("unpoisoned").push(ctx.usage.output_tokens);
            futures::future::ready(Ok(Decision::Proceed)).boxed()
        }));
        let mut options = AgentOptions::<()>::default();
        options.name = "payer".to_owned();
        options.tools = vec![send()];
        options.middleware = vec![watch];
        let resumed = define_agent(second.clone(), budget, options).expect("a valid agent");
        let state = restore(&serde_json::to_string(&first.state).expect("JSON"));
        let answers = approvals(json!({ "pay-3": { "answer": "approved" } }));
        let run = resumed.resume(&state, answers, RunOptions::default()).expect("the run resumes");
        let result = block_on(run.result());
        let seen = seen.lock().expect("unpoisoned").clone();
        (result, second.requests(), seen)
    };

    let (_, requests, seen) = across(8, 3);
    let limits: Vec<Option<u64>> =
        requests.iter().map(|request| request.max_output_tokens).collect();
    assert_eq!(limits, vec![Some(2)]);
    assert_eq!(seen, vec![8]);
    let (result, requests, _) = across(10, 3);
    assert_eq!(result.stop_reason, Some(StopReason::Budget));
    assert!(requests.is_empty());
    let (result, requests, _) = across(1, 1);
    assert_eq!(result.stop_reason, Some(StopReason::MaxSteps));
    assert!(requests.is_empty());
}

/// given a beforeTool hook that interrupts transfers to a new payee, when the model calls the
/// transfer, then the request carries the tool call, its effect and a fresh id, and the transfer
/// waits
#[test]
fn a_before_tool_interrupt_carries_the_call_and_its_effect() {
    let mut new_payee = Middleware::default();
    new_payee.before_tool = Some(Arc::new(|_, call: lugos_core::ToolCall| {
        let decision = if call.name == "transfer" {
            Decision::Interrupt { reason: "ACME is a new payee".to_owned() }
        } else {
            Decision::Proceed
        };
        futures::future::ready(Ok(decision)).boxed()
    }));
    let sent = Sent::default();
    let small = json!([
        { "type": "tool-call", "callId": "c1", "name": "transfer", "input": r#"{"to":"ACME","amount":10}"# },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ]);
    let mut options = AgentOptions::<()>::default();
    options.name = "banker".to_owned();
    options.tools = vec![Arc::new(Transfer { sent: Arc::clone(&sent) })];
    options.middleware = vec![new_payee];
    options.ids = Some(sequential_ids("hook-"));
    let agent = define_agent(scripted_model(vec![small]), Budget::new(2), options).expect("valid");

    let result =
        block_on(agent.run("Pay ACME 10.", RunOptions::default()).expect("starts").result());

    assert!(sent.lock().expect("unpoisoned").is_empty());
    assert_eq!(
        to_json(&result.state.expect("a state").approvals),
        json!([{
            "requestId": "hook-3",
            "reason": "ACME is a new payee",
            "call": { "callId": "c1", "name": "transfer", "input": r#"{"to":"ACME","amount":10}"# },
            "effect": "external",
        }])
    );
}

/// given a beforeModel hook that interrupts for a human, when the run resumes approved or denied,
/// then the request carries no tool call, approved calls the model and denied ends the run with
/// denied without a model call
#[test]
fn a_before_model_interrupt_resumes_approved_or_denied() {
    let agent = |model: Arc<ScriptedModel>, review: bool| {
        let mut options = AgentOptions::<()>::default();
        options.name = "supervised".to_owned();
        if review {
            let mut middleware = Middleware::default();
            middleware.before_model = Some(Arc::new(|_| {
                let reason = "a supervisor must allow this chat".to_owned();
                futures::future::ready(Ok(Decision::Interrupt { reason })).boxed()
            }));
            options.middleware = vec![middleware];
        }
        options.ids = Some(sequential_ids("sup-"));
        define_agent(model, Budget::new(2), options).expect("a valid agent")
    };

    let first = agent(scripted_model(vec![]), true).run("Hi", RunOptions::default());
    let first = block_on(first.expect("the run starts").result());
    assert_eq!(first.stop_reason, Some(StopReason::Interrupted));
    let state = first.state.expect("a state");
    assert_eq!(
        to_json(&state.approvals),
        json!([{ "requestId": "sup-2", "reason": "a supervisor must allow this chat" }])
    );
    // A request from a model-level hook (before_model) carries no tool call: `call` and `effect`
    // are options, so match before reading the tool's name.
    let request = &state.approvals[0];
    let subject = match &request.call {
        None => "the conversation".to_owned(),
        Some(call) => format!("tool {}", call.name),
    };
    assert_eq!(subject, "the conversation");
    let stored = serde_json::to_string(&state).expect("JSON");

    let allowed = scripted_model(vec![say("Hello.")]);
    let answers = approvals(json!({ "sup-2": { "answer": "approved" } }));
    let run = agent(allowed, false).resume(&restore(&stored), answers, RunOptions::default());
    let approved = block_on(run.expect("the run resumes").result());
    assert_eq!(approved.stop_reason, Some(StopReason::End));
    assert_eq!(approved.output, Some(json!("Hello.")));

    let refused = scripted_model(vec![say("never sent")]);
    let answers = approvals(json!({ "sup-2": { "answer": "denied" } }));
    let run =
        agent(refused.clone(), false).resume(&restore(&stored), answers, RunOptions::default());
    let denied = block_on(run.expect("the run resumes").result());
    assert_eq!(denied.stop_reason, Some(StopReason::Denied));
    assert!(refused.requests().is_empty());
}
