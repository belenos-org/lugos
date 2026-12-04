// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/end-a-run-with-an-answer-tool.test.ts
//!
//! Task: make the model answer through a tool: `end_on` names the end tool, whose returned value
//! ends the run as `result.output`. The run is then in tool-only mode: every request requires a
//! tool call by default, no text reaches the events, and a reply without a tool call is an error.

use futures::executor::block_on;
use futures::future::BoxFuture;
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, BoxError, Budget, Decision, Effect, ErrorCode, LugosError,
    Middleware, ModelPort, ModelRequest, ModelStreamPart, NamedTool, OutputSchema, RunOptions,
    StopReason, StreamText, Tool, ToolCall, ToolChoice, ToolContext, ToolOutput, ToolSpec,
    define_agent,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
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

/// A reply with some text and the given tool calls.
fn calls(called: &[(&str, &str, &str)]) -> Value {
    let mut parts = vec![json!({ "type": "text-delta", "delta": "Let me see." })];
    for (call_id, name, input) in called {
        parts.push(json!({ "type": "tool-call", "callId": call_id, "name": name, "input": input }));
    }
    parts.push(json!({ "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 5 } }));
    Value::Array(parts)
}

/// A read tool whose execute maps its input to its value.
struct ReadTool {
    spec: Value,
    execute: fn(Value) -> Value,
}

impl Tool for ReadTool {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(self.spec.clone()).expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        futures::future::ready(Ok(ToolOutput::Value((self.execute)(input)))).boxed()
    }
}

fn search() -> Arc<dyn Tool> {
    Arc::new(ReadTool {
        spec: json!({ "name": "search", "description": "Search the knowledge base.", "inputSchema": { "type": "object" } }),
        execute: |_| json!({ "passages": ["lugos is a small TypeScript SDK for agents."] }),
    })
}

fn answer() -> Arc<dyn Tool> {
    Arc::new(ReadTool {
        spec: json!({
            "name": "answer",
            "description": "Give the final answer as a card.",
            "inputSchema": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] },
        }),
        execute: |input| json!({ "card": input }),
    })
}

/// The reader's options: `end_on: answer`, with `tools`.
fn reader(tools: Vec<Arc<dyn Tool>>) -> AgentOptions {
    let mut options = AgentOptions::<()>::default();
    options.name = "reader".to_owned();
    options.tools = tools;
    options.end_on = Some("answer".to_owned());
    options
}

fn define(
    model: &Arc<ScriptedModel>,
    options: AgentOptions,
    steps: u64,
) -> Result<Agent, LugosError> {
    define_agent(model.clone(), Budget::new(steps), options)
}

/// given endOn: 'answer', when the model searches then calls answer, then every request requires
/// a tool call, no text is emitted and the answer tool's value is the output
#[test]
fn the_answer_tools_value_is_the_output() {
    let model = scripted_model(vec![
        calls(&[("c1", "search", "{}")]),
        calls(&[("c2", "answer", r#"{"text":"A small SDK."}"#)]),
    ]);
    let options = reader(vec![search(), answer()]);
    let agent = define(&model, options, 4).expect("a valid agent");

    let mut run = agent.run("What is lugos?", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.by_ref().collect());
    let result = block_on(run.result());

    let choices: Vec<ToolChoice> =
        model.requests().into_iter().map(|request| request.tool_choice).collect();
    assert_eq!(choices, vec![ToolChoice::Required, ToolChoice::Required]);
    assert!(!events.iter().any(|event| matches!(event, AgentEvent::TextDelta { .. })));
    assert_eq!(
        serde_json::to_value(events.last()).expect("JSON"),
        json!({ "type": "run.finished", "stopReason": "end", "output": { "card": { "text": "A small SDK." } } })
    );
    // The output of an end tool is any JSON value.
    assert_eq!(result.output, Some(json!({ "card": { "text": "A small SDK." } })));
}

/// given a reply that calls answer twice, when both return, then the later tool call in reply
/// order gives the output
#[test]
fn the_later_answer_in_reply_order_gives_the_output() {
    let model = scripted_model(vec![calls(&[
        ("c1", "answer", r#"{"text":"draft"}"#),
        ("c2", "answer", r#"{"text":"final"}"#),
    ])]);
    let agent = define(&model, reader(vec![answer()]), 2).expect("valid");

    let result = block_on(agent.run("Answer.", RunOptions::default()).expect("starts").result());
    assert_eq!(result.output, Some(json!({ "card": { "text": "final" } })));
}

/// given an afterTool hook that denies the first answer, when the model answers again, then the
/// denied value goes back to the model and only the later answer ends the run
#[test]
fn a_denied_answer_goes_back_to_the_model() {
    let checked = Arc::new(AtomicUsize::new(0));
    let mut fact_check = Middleware::default();
    fact_check.after_tool = Some(Arc::new(move |_, call: ToolCall, _| {
        let decision = if call.name == "answer" && checked.fetch_add(1, Ordering::SeqCst) == 0 {
            Decision::Deny { reason: "cite a source".to_owned() }
        } else {
            Decision::Proceed
        };
        futures::future::ready(Ok(decision)).boxed()
    }));
    let model = scripted_model(vec![
        calls(&[("c1", "answer", r#"{"text":"Trust me."}"#)]),
        calls(&[("c2", "answer", r#"{"text":"Per the docs: a small SDK."}"#)]),
    ]);
    let mut options = reader(vec![answer()]);
    options.middleware = vec![fact_check];
    let agent = define(&model, options, 3).expect("a valid agent");

    let result =
        block_on(agent.run("What is lugos?", RunOptions::default()).expect("starts").result());

    let requests = model.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(
        serde_json::to_value(requests[1].messages.last()).expect("JSON"),
        json!({
            "role": "tool",
            "content": [{
                "type": "tool-result",
                "callId": "c1",
                "name": "answer",
                "kind": "denied",
                "output": { "code": "denied", "message": "cite a source" },
            }],
        })
    );
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.output, Some(json!({ "card": { "text": "Per the docs: a small SDK." } })));
}

/// given a reply with text and no tool call, when it arrives in tool-only mode, then the run ends
/// with run.error tool_call_missing
#[test]
fn a_reply_without_a_tool_call_is_an_error() {
    let model = scripted_model(vec![json!([
        { "type": "text-delta", "delta": "lugos is a small SDK." },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])]);
    let agent = define(&model, reader(vec![answer()]), 2).expect("valid");

    let run = agent.run("What is lugos?", RunOptions::default()).expect("the run starts");
    let events: Vec<AgentEvent> = block_on(run.collect());

    assert!(!events.iter().any(|event| matches!(event, AgentEvent::TextDelta { .. })));
    let last = serde_json::to_value(events.last()).expect("JSON");
    assert_eq!(last["type"], json!("run.error"));
    assert_eq!(last["error"]["code"], json!("tool_call_missing"));
}

/// given a tool choice, when the agent is defined, then a named choice may only be the end tool,
/// required needs endOn, and endOn must name one of the tools
#[test]
fn a_tool_choice_is_checked_when_the_agent_is_defined() {
    let model = scripted_model(vec![]);
    let base = || {
        let mut options = AgentOptions::<()>::default();
        options.name = "reader".to_owned();
        options.tools = vec![search(), answer()];
        options
    };
    let named = |name: &str| ToolChoice::Tool(NamedTool { name: name.to_owned() });
    let with = |end_on: Option<&str>, choice: Option<ToolChoice>| {
        let mut options = base();
        options.end_on = end_on.map(str::to_owned);
        options.tool_choice = choice;
        define(&model, options, 2).err().map(|error| (error.code, error.message))
    };
    let refused = |end_on: Option<&str>, choice: Option<ToolChoice>| {
        with(end_on, choice).map(|(code, _)| code) == Some(ErrorCode::ConfigInvalid)
    };

    assert_eq!(with(Some("answer"), Some(named("answer"))), None);
    assert_eq!(with(Some("answer"), Some(ToolChoice::Auto)), None);
    assert!(refused(Some("answer"), Some(named("search"))));
    assert!(refused(None, Some(named("answer"))));
    assert!(refused(None, Some(ToolChoice::Required)));
    assert!(refused(Some("answer"), Some(ToolChoice::None)));
    assert_eq!(
        with(Some("reply"), None),
        Some((ErrorCode::ConfigInvalid, "endOn names an unknown tool: reply".to_owned()))
    );
    let mut live = base();
    live.end_on = Some("answer".to_owned());
    live.stream_text = Some(StreamText::Live);
    assert_eq!(
        define(&model, live, 2).err().map(|error| error.code),
        Some(ErrorCode::ConfigInvalid)
    );
    // The end tool's value is the output: an output schema as well would be a second answer.
    let mut both = base();
    both.end_on = Some("answer".to_owned());
    let schema = json!({ "type": "object" }).as_object().cloned().expect("an object");
    both.output = Some(OutputSchema::new(schema, Ok));
    assert_eq!(
        define(&model, both, 2).err().map(|error| error.code),
        Some(ErrorCode::ConfigInvalid)
    );
    assert!(model.requests().is_empty());
}
