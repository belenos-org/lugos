// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/handle-a-run-that-stops-early.test.ts
//!
//! Task: tell why a run stopped and react to it: a stop reason, an error tool result the model
//! sees, a run.error, or a configuration mistake that is refused before any run.
//!
//! A Rust stream cannot throw: a model call fails with an `error` part, whose error value the run
//! reports as it is.

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, AgentEvent, AgentOptions, BoxError, Budget, Effect, ErrorCode, ModelPort,
    ModelRequest, ModelStreamPart, RunHandle, RunOptions, SerializableError, StopReason, Tool,
    ToolContext, ToolOutput, ToolResult, ToolSpec, Usage, define_agent,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// A scripted model: model call n streams turn n and keeps the request it received; a model call
/// past the script fails.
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
        let message = format!("no scripted turn for model call {}", requests.len());
        let turn = self.turns.get(requests.len() - 1).cloned().unwrap_or_else(
            || json!([{ "type": "error", "error": { "name": "Error", "message": message } }]),
        );
        let parts: Vec<ModelStreamPart> = serde_json::from_value(turn).expect("stream parts");
        stream::iter(parts).boxed()
    }
}

fn call_tool(call_id: &str, input: &str) -> Value {
    json!([
        { "type": "tool-call", "callId": call_id, "name": "echo", "input": input },
        { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 10, "outputTokens": 5 } },
    ])
}

fn answer() -> Value {
    json!([
        { "type": "text-delta", "delta": "Done." },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 2 } },
    ])
}

/// Echoes a text. Its validator accepts `{ text: string }`, as a schema library would.
struct Echo;

impl Tool for Echo {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({
            "name": "echo",
            "description": "Echo a text.",
            "inputSchema": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] },
        }))
        .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        match input["text"].as_str() {
            Some(text) => Ok(json!({ "text": text })),
            None => Err(vec!["text must be a string".to_owned()]),
        }
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok(ToolOutput::Value(input["text"].clone()))).boxed()
    }
}

/// A read tool of the given name and description, whose execute is `execute`.
struct Plain<F> {
    name: &'static str,
    description: &'static str,
    execute: F,
}

impl<F> Tool for Plain<F>
where
    F: Fn() -> Result<ToolOutput, BoxError> + Send + Sync,
{
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(json!({ "name": self.name, "description": self.description, "inputSchema": { "type": "object" } }))
            .expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready((self.execute)()).boxed()
    }
}

fn agent(
    name: &str,
    model: Arc<ScriptedModel>,
    tools: Vec<Arc<dyn Tool>>,
    budget: Budget,
) -> lugos_core::Agent {
    let mut options = AgentOptions::<()>::default();
    options.name = name.to_owned();
    options.tools = tools;
    define_agent(model, budget, options).expect("a valid agent")
}

fn events_of(run: &mut RunHandle) -> Vec<AgentEvent> {
    block_on(run.by_ref().collect())
}

fn to_json<T: serde::Serialize + ?Sized>(value: &T) -> Value {
    serde_json::to_value(value).expect("a JSON form")
}

fn terminal(event: Option<&AgentEvent>) -> bool {
    matches!(event, Some(AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. }))
}

/// given a model that keeps asking for tools and maxSteps: 2, when it runs, then the model is
/// called exactly twice and the run ends with max_steps
#[test]
fn a_model_that_keeps_asking_for_tools_ends_with_max_steps() {
    let model = scripted_model(vec![
        call_tool("c1", r#"{"text":"a"}"#),
        call_tool("c2", r#"{"text":"b"}"#),
        call_tool("c3", r#"{"text":"c"}"#),
    ]);
    let looping = agent("looping", model.clone(), vec![Arc::new(Echo)], Budget::new(2));

    let mut run = looping.run("Go.", RunOptions::default()).expect("the run starts");
    let events = events_of(&mut run);

    assert_eq!(model.requests().len(), 2);
    let results = events.iter().filter(|event| matches!(event, AgentEvent::ToolResult { .. }));
    assert_eq!(results.count(), 2);
    assert_eq!(
        to_json(&events.last()),
        json!({ "type": "run.finished", "stopReason": "max_steps" })
    );
    assert_eq!(block_on(run.result()).stop_reason, Some(StopReason::MaxSteps));
}

/// given a request that cannot fit the input tokens left, when the run starts, then the model is
/// never called and the run ends with budget, charged nothing
#[test]
fn a_request_that_cannot_fit_ends_with_budget() {
    let model = scripted_model(vec![answer()]);
    let mut budget = Budget::new(4);
    budget.max_input_tokens = Some(10);
    let tight = agent("tight", model.clone(), vec![], budget);

    let run = tight.run("A question longer than ten tokens.", RunOptions::default());
    let result = block_on(run.expect("the run starts").result());

    assert!(model.requests().is_empty());
    assert_eq!(
        to_json(&result),
        json!({ "stopReason": "budget", "usage": { "inputTokens": 0, "outputTokens": 0 } })
    );
}

/// given a signal aborted before the run starts, when it runs, then it emits run.started then
/// run.finished aborted, with no step and no model call
#[test]
fn a_signal_aborted_before_the_run_starts() {
    let model = scripted_model(vec![answer()]);
    let gone = agent("gone", model.clone(), vec![], Budget::new(4));
    let leave = AbortController::new();
    leave.abort();

    let mut options = RunOptions::default();
    options.signal = Some(leave.signal());
    let events = events_of(&mut gone.run("Hi", options).expect("the run starts"));

    let types: Vec<Value> = events.iter().map(|event| to_json(event)["type"].clone()).collect();
    assert_eq!(types, vec![json!("run.started"), json!("run.finished")]);
    assert_eq!(to_json(&events.last()), json!({ "type": "run.finished", "stopReason": "aborted" }));
    assert!(model.requests().is_empty());
}

/// given model mistakes (an unknown tool, input that is not JSON, input the validator refuses) and
/// a tool that throws, when they run, then each goes back to the model as an error tool result
/// and the run goes on
#[test]
fn model_mistakes_and_failing_tools_go_back_as_error_results() {
    let broken = Plain {
        name: "broken",
        description: "Always fails.",
        execute: || Err("the warehouse is closed".into()),
    };
    let model = scripted_model(vec![
        json!([
            { "type": "tool-call", "callId": "c1", "name": "delete_everything", "input": "{}" },
            { "type": "tool-call", "callId": "c2", "name": "echo", "input": "{not json" },
            { "type": "tool-call", "callId": "c3", "name": "echo", "input": r#"{"text":42}"# },
            { "type": "tool-call", "callId": "c4", "name": "broken", "input": "{}" },
            { "type": "tool-call", "callId": "c5", "name": "echo", "input": r#"{"text":"fine"}"# },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ]),
        answer(),
    ]);
    let sloppy =
        agent("sloppy", model.clone(), vec![Arc::new(Echo), Arc::new(broken)], Budget::new(4));

    let mut run = sloppy.run("Go.", RunOptions::default()).expect("the run starts");
    let results: Vec<ToolResult> = events_of(&mut run)
        .into_iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result } => Some(result),
            _ => None,
        })
        .collect();

    let error = |call_id: &str, name: &str, code: &str, message: &str| json!({ "callId": call_id, "name": name, "kind": "error", "output": { "code": code, "message": message } });
    // The failing tool's error is named by the host: `Error` in Rust (divergence D-1).
    let expected = json!([
        error("c1", "delete_everything", "unknown_tool", "Unknown tool: delete_everything"),
        error("c2", "echo", "input_invalid", "Invalid input: not valid JSON"),
        error("c3", "echo", "input_invalid", "Invalid input: text must be a string"),
        error("c4", "broken", "tool_failed", "Error: the warehouse is closed"),
        { "callId": "c5", "name": "echo", "kind": "value", "output": "fine" },
    ]);
    assert_eq!(to_json(&results), expected);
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
        to_json(&model.requests()[1].messages.last()),
        json!({ "role": "tool", "content": parts })
    );
    assert_eq!(block_on(run.result()).stop_reason, Some(StopReason::End));
}

/// given a reply cut short by its output limit, when the stream ends, then the run ends with
/// run.error model_incomplete, the reply is charged and its tool call does not run
#[test]
fn a_reply_cut_short_by_its_output_limit_is_an_error() {
    let executed = Arc::new(AtomicU64::new(0));
    let count = Arc::clone(&executed);
    let counted = Plain {
        name: "echo",
        description: "Count the executions.",
        execute: move || Ok(ToolOutput::Value(json!(count.fetch_add(1, Ordering::SeqCst) + 1))),
    };
    let model = scripted_model(vec![json!([
        { "type": "text-delta", "delta": "Your order is" },
        { "type": "tool-call", "callId": "c1", "name": "echo", "input": r#"{"text":"x"}"# },
        { "type": "finish", "finishReason": { "unified": "length" }, "usage": { "inputTokens": 9, "outputTokens": 50 } },
    ])]);
    let cut = agent("cut", model, vec![Arc::new(counted)], Budget::new(4));

    let mut run = cut.run("Where is my order?", RunOptions::default()).expect("the run starts");
    let events = events_of(&mut run);
    let result = block_on(run.result());

    assert_eq!(
        to_json(&events[events.len() - 2..]),
        json!([
            { "type": "usage", "usage": { "inputTokens": 9, "outputTokens": 50 } },
            {
                "type": "run.error",
                "error": {
                    "name": "LugosError",
                    "message": "the model reply is incomplete (finish reason: length)",
                    "code": "model_incomplete",
                },
            },
        ])
    );
    assert_eq!(executed.load(Ordering::SeqCst), 0);
    assert_eq!(result.stop_reason, None);
    assert_eq!(result.error.and_then(|error| error.code), Some("model_incomplete".to_owned()));
    assert_eq!(result.usage, Usage { input_tokens: 9, output_tokens: 50, ..Usage::default() });
}

/// given a stream that ends without a finish part, when it ends, then the run ends with run.error
/// model_incomplete and the reply is charged at its worst case
#[test]
fn a_stream_without_a_finish_part_is_charged_at_its_worst_case() {
    let model = scripted_model(vec![json!([{ "type": "text-delta", "delta": "Your order is" }])]);
    let mut budget = Budget::new(4);
    budget.max_output_tokens = Some(30);
    let cut = agent("cut", model.clone(), vec![], budget);

    let run = cut.run("Where is my order?", RunOptions::default());
    let result = block_on(run.expect("the run starts").result());

    assert_eq!(model.requests().len(), 1);
    assert_eq!(
        result.error,
        Some(SerializableError {
            name: "LugosError".to_owned(),
            message: "the model reply is incomplete (no finish part)".to_owned(),
            code: Some("model_incomplete".to_owned()),
        })
    );
    assert_eq!(result.usage.output_tokens, 30);
    assert!(result.usage.estimated);
}

/// given a model call that fails with a coded error, when the run handles it, then result
/// resolves with that error as a serializable value, it does not reject
#[test]
fn a_failed_model_call_is_a_serializable_error() {
    let expected = json!({ "name": "LugosError", "message": "too many requests, retry in 30 s", "code": "rate_limited" });
    let failing = scripted_model(vec![json!([{ "type": "error", "error": expected }])]);
    let unlucky = agent("unlucky", failing, vec![], Budget::new(4));

    let mut run = unlucky.run("Hi", RunOptions::default()).expect("the run starts");
    let events = events_of(&mut run);
    let error = block_on(run.result()).error;

    assert_eq!(to_json(&error), expected);
    assert_eq!(to_json(&events.last()), json!({ "type": "run.error", "error": expected }));
    // The request may have reached the provider, so the model call is charged at its worst case.
    let charged = to_json(&events[events.len() - 2]);
    assert_eq!(charged["type"], json!("usage"));
    assert_eq!(charged["usage"]["estimated"], json!(true));

    // A stream that reports an error part ends the same way, and nothing after it is read.
    let cut = scripted_model(vec![json!([
        { "type": "error", "error": { "name": "Error", "message": "connection reset" } },
        { "type": "text-delta", "delta": "late" },
    ])]);
    let after = events_of(
        &mut agent("cut", cut, vec![], Budget::new(1))
            .run("Hi", RunOptions::default())
            .expect("starts"),
    );
    assert_eq!(
        to_json(&after.last()),
        json!({ "type": "run.error", "error": { "name": "Error", "message": "connection reset" } })
    );
    assert!(!after.iter().any(|event| matches!(event, AgentEvent::TextDelta { .. })));
}

/// given any way a run ends, when it ends, then exactly one terminal event is emitted, and it is
/// the last one
#[test]
fn exactly_one_terminal_event_ends_every_run() {
    let leave = AbortController::new();
    leave.abort();
    let mut aborted = RunOptions::default();
    aborted.signal = Some(leave.signal());
    let runs = vec![
        agent("end", scripted_model(vec![answer()]), vec![], Budget::new(1))
            .run("a", RunOptions::default()),
        agent(
            "steps",
            scripted_model(vec![call_tool("c", r#"{"text":"a"}"#)]),
            vec![Arc::new(Echo)],
            Budget::new(1),
        )
        .run("b", RunOptions::default()),
        agent("abort", scripted_model(vec![answer()]), vec![], Budget::new(1)).run("c", aborted),
        agent("error", scripted_model(vec![]), vec![], Budget::new(1))
            .run("d", RunOptions::default()),
    ];
    for run in runs {
        let events = events_of(&mut run.expect("the run starts"));
        assert_eq!(events.iter().filter(|event| terminal(Some(event))).count(), 1);
        assert!(terminal(events.last()));
    }
}

/// given a configuration that can never work, when defineAgent is called, then it throws
/// LugosConfigError with code config_invalid, before any run
#[test]
fn a_configuration_that_can_never_work_is_refused() {
    let model = scripted_model(vec![]);
    let twin = || -> Arc<dyn Tool> {
        Arc::new(Plain {
            name: "echo",
            description: "Another tool with the same name.",
            execute: || Ok(ToolOutput::Value(Value::Null)),
        })
    };
    let define = |budget: Budget, max_parallel_tools: usize, tools: Vec<Arc<dyn Tool>>| {
        let mut options = AgentOptions::<()>::default();
        options.name = "a".to_owned();
        options.max_parallel_tools = max_parallel_tools;
        options.tools = tools;
        define_agent(model.clone(), budget, options)
    };
    // Limits are integers by their types in Rust: a fractional, negative, NaN or infinite limit
    // does not compile; the limits that compile and can never work are refused.
    let mistakes = [
        define(Budget::new(0), 4, vec![]),
        define(Budget::new(2), 0, vec![]),
        define(Budget::new(2), 4, vec![Arc::new(Echo), twin()]),
    ];
    for mistake in &mistakes {
        let error = mistake.as_ref().err().expect("refused");
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
        assert_eq!(SerializableError::from(error).name, "LugosConfigError");
    }
    assert_eq!(
        mistakes[2].as_ref().err().map(|error| error.message.clone()),
        Some("two tools are named echo".to_owned())
    );
    // Valid limits define an agent: zero token limits are allowed, as is max_parallel_tools: 1.
    let mut budget = Budget::new(1);
    budget.max_input_tokens = Some(0);
    budget.max_output_tokens = Some(0);
    assert!(define(budget, 1, vec![Arc::new(Echo)]).is_ok());
}
