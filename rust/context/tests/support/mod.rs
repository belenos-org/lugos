// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Shared doubles of lugos-context's tests: stub tools, scripted agents, runs, and the scripted
//! runs of the wave-3 fixtures (`scripts/conformance/wave3/runs.ts`) replayed with this core.
#![allow(dead_code)]

use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, BoxError, Budget, Effect, Message, Middleware, ModelRequest,
    ModelStreamPart, PreparedRequest, RunOptions, RunResult, Tool, ToolContext, ToolError,
    ToolOutput, ToolSpec, UserPart, define_agent,
};
use lugos_testing::{FakeModel, fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// A stub tool: its output is `errors[call id]`, else `outputs[call id]`, else its input, else
/// `<name> done`; each execution is logged by name.
pub struct Stub {
    pub spec: ToolSpec,
    pub effect: Effect,
    pub outputs: HashMap<String, Value>,
    pub errors: HashMap<String, ToolError>,
    pub echo: bool,
    pub executed: Arc<Mutex<Vec<String>>>,
}

impl<C: Send + Sync + 'static> Tool<C> for Stub {
    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.executed.lock().expect("unpoisoned").push(self.spec.name.clone());
        if let Some(error) = self.errors.get(&ctx.call_id) {
            return future::ready(Ok(ToolOutput::from(error.clone()))).boxed();
        }
        let output = match self.outputs.get(&ctx.call_id) {
            Some(output) => output.clone(),
            None if self.echo => input,
            None => json!(format!("{} done", self.spec.name)),
        };
        future::ready(Ok(ToolOutput::from(output))).boxed()
    }
}

/// A read tool with an object schema, returning `outputs` by call id or `<name> done`.
pub fn stub(name: &str, description: &str, outputs: Value) -> Stub {
    Stub {
        spec: serde_json::from_value(json!({
            "name": name, "description": description, "inputSchema": { "type": "object" },
        }))
        .expect("a tool spec"),
        effect: Effect::Read,
        outputs: serde_json::from_value(outputs).unwrap_or_default(),
        errors: HashMap::new(),
        echo: false,
        executed: Arc::default(),
    }
}

/// Stream parts written as the reference's JSON.
pub fn parts(value: Value) -> Vec<ModelStreamPart> {
    serde_json::from_value(value).expect("stream parts")
}

/// A reply that calls `name` with `input` (a JSON text).
pub fn call(call_id: &str, name: &str, input: &str) -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "tool-call", "callId": call_id, "name": name, "input": input },
        { "type": "finish", "finishReason": { "unified": "tool-calls" } },
    ]))
}

/// A final text reply.
pub fn answer(text: &str) -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]))
}

/// A user message of one text.
pub fn user(text: &str) -> Message {
    Message::User { content: vec![UserPart::Text { text: text.to_owned() }] }
}

/// The agent's settings beyond its model and tools.
#[derive(Default)]
pub struct Settings {
    pub name: String,
    pub instructions: Option<String>,
    pub end_on: Option<String>,
    pub middleware: Vec<Middleware>,
    pub max_steps: u64,
}

/// An agent on `model` with `tools`, a fixed clock and sequential ids.
pub fn agent(model: Arc<FakeModel>, tools: Vec<Arc<dyn Tool>>, settings: Settings) -> Agent {
    let mut options = AgentOptions::default();
    options.name = settings.name;
    options.instructions = settings.instructions;
    options.end_on = settings.end_on;
    options.tools = tools;
    options.middleware = settings.middleware;
    options.clock = Some(Arc::new(fixed_clock(1_000, 1)));
    options.ids = Some(Arc::new(sequential_ids("run-")));
    define_agent(model, Budget::new(settings.max_steps), options).expect("an agent")
}

/// Every event of a run and its result.
pub fn run<C: Send + Sync + 'static>(
    agent: &Agent<C>,
    input: &str,
    options: RunOptions<C>,
) -> (Vec<AgentEvent>, RunResult) {
    let mut handle = agent.run(input, options).expect("the run starts");
    let events = block_on(handle.by_ref().collect());
    (events, block_on(handle.result()))
}

/// The tool names of each request.
pub fn tool_names(requests: &[ModelRequest]) -> Vec<Vec<String>> {
    requests
        .iter()
        .map(|request| request.tools.iter().map(|spec| spec.name.clone()).collect())
        .collect()
}

/// A middleware that only rewrites requests with `hook`.
pub fn preparing<C>(
    hook: impl Fn(PreparedRequest) -> BoxFuture<'static, Result<PreparedRequest, BoxError>>
    + Send
    + Sync
    + 'static,
) -> Middleware<C> {
    let mut middleware = Middleware::default();
    middleware.prepare_model = Some(Arc::new(move |_, request| hook(request)));
    middleware
}

/// The agent of a fixture's `setup` (the vocabulary of `scripts/conformance/wave3/runs.ts`, as
/// the context fixtures use it: stub tools whose calls return a value or a coded error), with
/// `middleware`, and its scripted model.
pub fn replayed(setup: &Value, middleware: Vec<Middleware>) -> (Agent, Arc<FakeModel>) {
    let config = &setup["agent"];
    let tools: Vec<Arc<dyn Tool>> = config["tools"]
        .as_array()
        .expect("tools")
        .iter()
        .map(|tool| {
            let calls = tool["calls"].as_object().expect("calls");
            let (failing, returning): (Vec<_>, Vec<_>) =
                calls.iter().partition(|(_, call)| call.get("error").is_some());
            let error = |call: &Value| {
                let code = serde_json::from_value(call["code"].clone()).expect("a tool error code");
                ToolError::new(code, call["message"].as_str().expect("a message"))
            };
            let stub = Stub {
                spec: serde_json::from_value(json!({
                    "name": tool["name"], "description": tool["description"],
                    "inputSchema": tool["inputSchema"],
                }))
                .expect("a tool spec"),
                effect: serde_json::from_value(tool["effect"].clone()).expect("an effect"),
                outputs: returning
                    .into_iter()
                    .map(|(id, call)| (id.clone(), call["value"].clone()))
                    .collect(),
                errors: failing
                    .into_iter()
                    .map(|(id, call)| (id.clone(), error(&call["error"])))
                    .collect(),
                echo: false,
                executed: Arc::default(),
            };
            Arc::new(stub) as Arc<dyn Tool>
        })
        .collect();
    let turns: Vec<Vec<ModelStreamPart>> =
        serde_json::from_value(setup["model"]["turns"].clone()).expect("turns");
    let model = Arc::new(fake_model(turns).with_id(setup["model"]["id"].as_str().unwrap_or("")));
    assert_eq!(config["clock"], json!({ "start": 1000, "step": 1 }));
    assert_eq!(setup["ids"]["prefix"], json!("run-"));
    let settings = Settings {
        name: config["name"].as_str().unwrap_or("").to_owned(),
        instructions: config["instructions"].as_str().map(str::to_owned),
        end_on: None,
        middleware,
        max_steps: config["budget"]["maxSteps"].as_u64().expect("maxSteps"),
    };
    (agent(model.clone(), tools, settings), model)
}

/// A fixture file of `conformance/fixtures/context/`.
pub fn fixture(name: &str) -> Value {
    let path =
        format!("{}/../../conformance/fixtures/context/{name}.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON")
}
