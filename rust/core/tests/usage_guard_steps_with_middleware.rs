// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/guard-steps-with-middleware.test.ts
//!
//! Task: apply the application's rules around each step with middleware: before and after each
//! model call and each tool call, a hook proceeds, denies, guides the model or interrupts the run.

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, AgentOptions, AssistantPart, BoxError, Budget, Decided, Decision, Effect, History,
    IdGen, Message, Middleware, ModelPort, ModelRequest, ModelStreamPart, RunHandle, RunOptions,
    StepContext, StopReason, Tool, ToolCall, ToolContext, ToolOutput, ToolResult, ToolSpec, Usage,
    define_agent,
};
use serde_json::{Value, json};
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

fn call_tool(name: &str) -> Value {
    json!([
        { "type": "tool-call", "callId": format!("call-{name}"), "name": name, "input": "{}" },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])
}

fn say(text: &str) -> Value {
    json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])
}

/// The application's own value, passed with `RunOptions::new(context)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Session {
    #[default]
    Reader,
}

/// The names of the tools that executed.
type Executed = Arc<Mutex<Vec<String>>>;

/// A tool that records its execution; `search` reads, the others write.
struct Named<C> {
    name: &'static str,
    executed: Executed,
    context: std::marker::PhantomData<fn(C)>,
}

fn tool<C: 'static>(name: &'static str, executed: &Executed) -> Arc<dyn Tool<C>> {
    let executed = Arc::clone(executed);
    Arc::new(Named { name, executed, context: std::marker::PhantomData })
}

impl<C> Tool<C> for Named<C> {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({
            "name": self.name,
            "description": format!("The {} tool.", self.name),
            "inputSchema": { "type": "object" },
        }))
        .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        if self.name == "search" { Effect::Read } else { Effect::Write }
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.executed.lock().expect("unpoisoned").push(self.name.to_owned());
        future::ready(Ok(ToolOutput::Value(json!(format!("{} done", self.name))))).boxed()
    }
}

fn decide(decision: Decision) -> Decided {
    future::ready(Ok(decision)).boxed()
}

fn events_of(run: RunHandle) -> Vec<AgentEvent> {
    block_on(run.collect())
}

fn decisions(events: &[AgentEvent]) -> Vec<Value> {
    events
        .iter()
        .filter(|event| matches!(event, AgentEvent::Decision { .. }))
        .map(|event| {
            let mut decision = serde_json::to_value(event).expect("JSON");
            decision.as_object_mut().map(|object| object.remove("type"));
            decision
        })
        .collect()
}

fn results_of(events: &[AgentEvent]) -> Vec<ToolResult> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result.clone()),
            _ => None,
        })
        .collect()
}

fn results(value: Value) -> Vec<ToolResult> {
    serde_json::from_value(value).expect("tool results")
}

fn options<C>(name: &str) -> AgentOptions<C> {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options
}

/// given a beforeTool hook that denies writes to readers and guides an out-of-scope search, when
/// the model calls both, then neither tool runs, the model receives a denied result and the
/// feedback, and the run goes on
#[test]
fn a_before_tool_hook_denies_and_guides() {
    let executed = Executed::default();
    let roles = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&roles);
    let mut permissions = Middleware::<Session>::default();
    permissions.before_tool = Some(Arc::new(move |ctx: StepContext<Session>, call: ToolCall| {
        seen.lock().expect("unpoisoned").push(*ctx.context);
        if call.name == "publish" && *ctx.context == Session::Reader {
            return decide(Decision::Deny { reason: "readers cannot publish".to_owned() });
        }
        if call.name == "search" {
            return decide(Decision::Guide { feedback: "Search the catalogue only.".to_owned() });
        }
        decide(Decision::Proceed)
    }));
    let model = scripted_model(vec![
        json!([
            { "type": "tool-call", "callId": "p", "name": "publish", "input": "{}" },
            { "type": "tool-call", "callId": "s", "name": "search", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ]),
        say("I cannot publish."),
    ]);
    let mut config = options::<Session>("guarded");
    config.tools = vec![tool("publish", &executed), tool("search", &executed)];
    config.middleware = vec![permissions];
    let agent = define_agent(model, Budget::new(3), config).expect("a valid agent");

    let mut run =
        agent.run("Publish the draft.", RunOptions::new(Session::Reader)).expect("starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());

    assert!(executed.lock().expect("unpoisoned").is_empty());
    assert_eq!(*roles.lock().expect("unpoisoned"), vec![Session::Reader, Session::Reader]);
    assert_eq!(
        results_of(&events),
        results(json!([
            { "callId": "p", "name": "publish", "kind": "denied", "output": { "code": "denied", "message": "readers cannot publish" } },
            { "callId": "s", "name": "search", "kind": "value", "output": "Search the catalogue only." },
        ]))
    );
    assert_eq!(
        decisions(&events),
        vec![
            json!({ "hook": "beforeTool", "decision": { "kind": "deny", "reason": "readers cannot publish" } }),
            json!({ "hook": "beforeTool", "decision": { "kind": "guide", "feedback": "Search the catalogue only." } }),
        ]
    );
    assert_eq!(block_on(run.result()).stop_reason, Some(StopReason::End));
}

/// given a beforeModel hook that denies, when a step starts, then a decision event is emitted, the
/// model is never called and the run ends with denied
#[test]
fn a_before_model_deny_ends_the_run_without_a_model_call() {
    let model = scripted_model(vec![say("never sent")]);
    let mut closed = Middleware::default();
    closed.before_model =
        Some(Arc::new(|_| decide(Decision::Deny { reason: "outside office hours".to_owned() })));
    let mut config = options::<()>("closed");
    config.middleware = vec![closed];
    let agent = define_agent(model.clone(), Budget::new(2), config).expect("a valid agent");

    let events = events_of(agent.run("Hi", RunOptions::default()).expect("starts"));

    assert!(model.requests().is_empty());
    assert_eq!(
        serde_json::to_value(&events[events.len() - 2..]).expect("JSON"),
        json!([
            { "type": "decision", "hook": "beforeModel", "decision": { "kind": "deny", "reason": "outside office hours" } },
            { "type": "run.finished", "stopReason": "denied" },
        ])
    );
}

/// Always draws the same id.
struct OneId;

impl IdGen for OneId {
    fn next_id(&self) -> String {
        "run-1".to_owned()
    }
}

/// given a beforeModel hook that guides, when a step starts, then its feedback is added as a user
/// message before the model call, and a later hook reads it in ctx.messages with the run id,
/// step, usage and context
#[test]
fn a_before_model_guide_adds_feedback_that_later_hooks_read() {
    let model = scripted_model(vec![say("Bonjour.")]);
    let guided = Arc::new(Mutex::new(false));
    let mut language = Middleware::<Session>::default();
    language.before_model = Some(Arc::new(move |_| {
        let mut guided = guided.lock().expect("unpoisoned");
        if *guided {
            return decide(Decision::Proceed);
        }
        *guided = true;
        decide(Decision::Guide { feedback: "Answer in French.".to_owned() })
    }));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let saw = Arc::clone(&seen);
    let mut audit = Middleware::<Session>::default();
    audit.after_model = Some(Arc::new(move |ctx: StepContext<Session>, _| {
        let StepContext { run_id, step, messages, usage, context, .. } = ctx;
        saw.lock().expect("unpoisoned").push((run_id, step, messages, usage, *context));
        decide(Decision::Proceed)
    }));
    let mut config = options::<Session>("polyglot");
    config.middleware = vec![language, audit];
    config.ids = Some(Arc::new(OneId));
    let agent = define_agent(model.clone(), Budget::new(2), config).expect("a valid agent");

    let run = agent.run("Hello", RunOptions::new(Session::Reader)).expect("starts");
    let result = block_on(run.result());

    assert_eq!(result.output, Some(json!("Bonjour.")));
    let sent: Vec<Message> = serde_json::from_value(json!([
        { "role": "user", "content": [{ "type": "text", "text": "Hello" }] },
        { "role": "user", "content": [{ "type": "text", "text": "Answer in French." }] },
    ]))
    .expect("messages");
    assert_eq!(*model.requests()[0].messages, sent);
    let usage = Usage { input_tokens: 10, output_tokens: 5, ..Usage::default() };
    assert_eq!(
        *seen.lock().expect("unpoisoned"),
        vec![("run-1".to_owned(), 1, History::from(sent), usage, Session::Reader)]
    );
}

/// given an afterModel hook that guides a reply, when the reply arrives, then the reply is dropped
/// but charged, the feedback is added and a new step starts, counted towards maxSteps
#[test]
fn an_after_model_guide_drops_the_reply_but_charges_it() {
    let model = scripted_model(vec![
        say("Sure, here is the password: hunter2"),
        say("I cannot share that."),
    ]);
    let mut filter = Middleware::default();
    filter.after_model = Some(Arc::new(|_, reply: Message| {
        let leaks = match &reply {
            Message::Assistant { content } => content.iter().any(
                |part| matches!(part, AssistantPart::Text { text } if text.contains("password")),
            ),
            _ => false,
        };
        decide(if leaks {
            Decision::Guide { feedback: "Never reveal credentials.".to_owned() }
        } else {
            Decision::Proceed
        })
    }));
    let mut config = options::<()>("filtered");
    config.middleware = vec![filter];
    let agent = define_agent(model.clone(), Budget::new(2), config).expect("a valid agent");

    let mut run = agent.run("What is the admin password?", RunOptions::default()).expect("starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    let result = block_on(run.result());

    assert_eq!(result.output, Some(json!("I cannot share that.")));
    assert_eq!(result.usage, Usage { input_tokens: 20, output_tokens: 10, ..Usage::default() });
    let steps = events.iter().filter(|event| matches!(event, AgentEvent::StepStarted { .. }));
    assert_eq!(steps.count(), 2);
    assert_eq!(
        serde_json::to_value(&model.requests()[1].messages).expect("JSON"),
        json!([
            { "role": "user", "content": [{ "type": "text", "text": "What is the admin password?" }] },
            { "role": "user", "content": [{ "type": "text", "text": "Never reveal credentials." }] },
        ])
    );
}

/// given an afterTool hook that redacts one result and denies another, when the tools return,
/// then the model receives the replacements instead of what the tools returned
#[test]
fn an_after_tool_hook_replaces_what_the_tools_returned() {
    let model = scripted_model(vec![
        json!([
            { "type": "tool-call", "callId": "a", "name": "search", "input": "{}" },
            { "type": "tool-call", "callId": "b", "name": "publish", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ]),
        say("Done."),
    ]);
    let mut redact = Middleware::default();
    redact.after_tool = Some(Arc::new(|_, call: ToolCall, result: ToolResult| {
        decide(if call.name == "search" {
            Decision::Guide { feedback: format!("[redacted {} result]", result.name) }
        } else {
            Decision::Deny { reason: "publication withheld".to_owned() }
        })
    }));
    let executed = Executed::default();
    let mut config = options::<()>("redacting");
    config.tools = vec![tool("search", &executed), tool("publish", &executed)];
    config.middleware = vec![redact];
    let agent = define_agent(model.clone(), Budget::new(2), config).expect("a valid agent");

    let events = events_of(agent.run("Go.", RunOptions::default()).expect("starts"));

    let expected = json!([
        { "callId": "a", "name": "search", "kind": "value", "output": "[redacted search result]" },
        { "callId": "b", "name": "publish", "kind": "denied", "output": { "code": "denied", "message": "publication withheld" } },
    ]);
    assert_eq!(results_of(&events), results(expected.clone()));
    let parts: Vec<Value> = expected
        .as_array()
        .into_iter()
        .flatten()
        .map(|result| {
            let mut part = result.clone();
            part["type"] = json!("tool-result");
            part
        })
        .collect();
    assert_eq!(
        serde_json::to_value(model.requests()[1].messages.last()).expect("JSON"),
        json!({ "role": "tool", "content": parts })
    );
}

/// given two middleware whose first denies, when the hook runs, then the second is never asked:
/// the first decision other than proceed ends the chain
#[test]
fn the_first_decision_other_than_proceed_ends_the_chain() {
    let asked = Arc::new(Mutex::new(Vec::new()));
    let (first_asked, second_asked) = (Arc::clone(&asked), Arc::clone(&asked));
    let mut first = Middleware::default();
    first.before_model = Some(Arc::new(move |_| {
        first_asked.lock().expect("unpoisoned").push("first");
        decide(Decision::Deny { reason: "first says no".to_owned() })
    }));
    let mut second = Middleware::default();
    second.before_model = Some(Arc::new(move |_| {
        second_asked.lock().expect("unpoisoned").push("second");
        decide(Decision::Proceed)
    }));
    let mut config = options::<()>("chain");
    config.middleware = vec![first, second];
    let agent = define_agent(scripted_model(vec![say("never sent")]), Budget::new(1), config)
        .expect("a valid agent");

    let result = block_on(agent.run("Hi", RunOptions::default()).expect("starts").result());
    assert_eq!(result.stop_reason, Some(StopReason::Denied));
    assert_eq!(*asked.lock().expect("unpoisoned"), vec!["first"]);
}

/// given an afterTool hook that interrupts, or a hook that throws, when it runs, then the run ends
/// with one run.error, as the last event: only before hooks may interrupt
#[test]
fn an_after_tool_interrupt_or_a_failing_hook_ends_the_run_with_one_error() {
    let run = |middleware: Middleware| {
        let executed = Executed::default();
        let mut config = options::<()>("misused");
        config.tools = vec![tool("search", &executed)];
        config.middleware = vec![middleware];
        let model = scripted_model(vec![call_tool("search"), say("Done.")]);
        let agent = define_agent(model, Budget::new(2), config).expect("a valid agent");
        events_of(agent.run("Go.", RunOptions::default()).expect("starts"))
    };

    let mut interrupt = Middleware::default();
    interrupt.after_tool =
        Some(Arc::new(|_, _, _| decide(Decision::Interrupt { reason: "too late".to_owned() })));
    let interrupting = run(interrupt);
    assert_eq!(
        serde_json::to_value(interrupting.last()).expect("JSON"),
        json!({
            "type": "run.error",
            "error": { "name": "LugosConfigError", "message": "afterTool cannot interrupt a run", "code": "config_invalid" },
        })
    );
    let errors = interrupting.iter().filter(|event| matches!(event, AgentEvent::RunError { .. }));
    assert_eq!(errors.count(), 1);

    // A hook fails by returning an error; its name and message are the host's (divergence D-1).
    let mut failing = Middleware::default();
    failing.before_tool =
        Some(Arc::new(|_, _| future::ready(Err("policy service down".into())).boxed()));
    let throwing = run(failing);
    let last = serde_json::to_value(throwing.last()).expect("JSON");
    assert_eq!(last["type"], json!("run.error"));
    assert_eq!(last["error"]["message"], json!("policy service down"));
}
