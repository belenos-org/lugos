// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Interrupted runs through a real agent, and a clock the test moves, for the hitl tests, as the
//! reference's `test/support/runs.ts`.
#![allow(dead_code, clippy::missing_panics_doc)]

use futures::FutureExt;
use futures::StreamExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    Agent, AgentEvent, AgentOptions, ApprovalRequest, BoxError, Budget, Clock, Effect,
    ModelStreamPart, RunHandle, RunOptions, SerializedRunState, StopReason, Tool, ToolContext,
    ToolOutput, ToolSpec, define_agent,
};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// Reads `value` as `T`, panicking on a malformed test value.
pub fn from_json<T: serde::de::DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).expect("a well-formed test value")
}

/// A reply that calls the named tools, each with the input `{ "to": "<name>" }`.
pub fn tool_turn(names: &[&str]) -> Vec<ModelStreamPart> {
    let mut parts: Vec<Value> = names
        .iter()
        .enumerate()
        .map(|(index, name)| {
            json!({
                "type": "tool-call", "callId": format!("call-{name}-{}", index + 1), "name": name,
                "input": json!({ "to": name }).to_string(),
            })
        })
        .collect();
    parts.push(json!({
        "type": "finish", "finishReason": { "unified": "tool-calls" },
        "usage": { "inputTokens": 10, "outputTokens": 5 },
    }));
    from_json(Value::Array(parts))
}

/// A final text reply.
pub fn text_turn(text: &str) -> Vec<ModelStreamPart> {
    from_json(json!([
        { "type": "text-delta", "delta": text },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 10, "outputTokens": 2 } },
    ]))
}

/// The names of the tools that ran, in order.
pub type Ran = Arc<Mutex<Vec<String>>>;

/// A tool that needs approval; each run of it appends its name to `ran`.
pub struct ApprovalTool {
    pub name: String,
    pub ran: Ran,
    pub inputs: Arc<Mutex<Vec<Value>>>,
}

impl Tool for ApprovalTool {
    fn spec(&self) -> ToolSpec {
        from_json(json!({
            "name": self.name, "description": format!("Runs {}.", self.name),
            "inputSchema": { "type": "object" },
        }))
    }

    fn effect(&self) -> Effect {
        Effect::External
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(true)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.ran.lock().expect("unpoisoned").push(self.name.clone());
        self.inputs.lock().expect("unpoisoned").push(input);
        future::ready(Ok(ToolOutput::Value(json!(format!("{} done", self.name))))).boxed()
    }
}

/// Tools that need approval; each run of one appends its name to `ran`.
pub fn approval_tools(names: &[&str], ran: &Ran) -> Vec<Arc<dyn Tool>> {
    names
        .iter()
        .map(|name| {
            let tool = ApprovalTool {
                name: (*name).to_owned(),
                ran: Arc::clone(ran),
                inputs: Arc::default(),
            };
            Arc::new(tool) as Arc<dyn Tool>
        })
        .collect()
}

/// An agent over the given tools whose scripted model plays `turns`, with ids `<prefix>N`.
pub fn scripted_agent(
    tools: Vec<Arc<dyn Tool>>,
    turns: Vec<Vec<ModelStreamPart>>,
    prefix: &str,
) -> Agent {
    let mut options = AgentOptions::default();
    options.name = "assistant".to_owned();
    options.tools = tools;
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    define_agent(Arc::new(fake_model(turns)), Budget::new(6), options).expect("a valid agent")
}

/// Every event of a run.
pub fn collect(handle: Result<RunHandle, lugos_core::LugosError>) -> Vec<AgentEvent> {
    block_on(handle.expect("the run starts").collect())
}

/// The interrupt events among `events`.
pub fn interrupts(events: &[AgentEvent]) -> Vec<AgentEvent> {
    events.iter().filter(|event| matches!(event, AgentEvent::Interrupt { .. })).cloned().collect()
}

/// The requests of the interrupt events among `events`.
pub fn requests(events: &[AgentEvent]) -> Vec<ApprovalRequest> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::Interrupt { request, .. } => Some(request.clone()),
            _ => None,
        })
        .collect()
}

/// The state of the first interrupt among `events`.
pub fn state_of(events: &[AgentEvent]) -> SerializedRunState {
    events
        .iter()
        .find_map(|event| match event {
            AgentEvent::Interrupt { state, .. } => Some((**state).clone()),
            _ => None,
        })
        .expect("the run was interrupted")
}

/// The run id of `run.started`.
pub fn run_id_of(events: &[AgentEvent]) -> String {
    events
        .iter()
        .find_map(|event| match event {
            AgentEvent::RunStarted { run_id, .. } => Some(run_id.clone()),
            _ => None,
        })
        .expect("the run started")
}

/// The stop reason of `run.finished`, if any.
pub fn stop_reason_of(events: &[AgentEvent]) -> Option<StopReason> {
    events.iter().find_map(|event| match event {
        AgentEvent::RunFinished { stop_reason, .. } => Some(*stop_reason),
        _ => None,
    })
}

/// A run interrupted for approval: its events, its interrupts, its run id and what ran.
pub struct Interrupted {
    pub events: Vec<AgentEvent>,
    pub asked: Vec<AgentEvent>,
    pub state: SerializedRunState,
    pub run_id: String,
    pub ran: Ran,
}

/// A run of a fresh agent that calls the named tools at once and is interrupted for approval.
pub fn interrupted_run(names: &[&str], prefix: &str) -> Interrupted {
    let ran = Ran::default();
    let agent = scripted_agent(approval_tools(names, &ran), vec![tool_turn(names)], prefix);
    let events = collect(agent.run("Do it.", RunOptions::default()));
    let asked = interrupts(&events);
    let state = state_of(&events);
    let run_id = state.run_id.clone();
    Interrupted { events, asked, state, run_id, ran }
}

/// A clock double that reads the time the test sets.
#[derive(Debug, Default)]
pub struct MovableClock(AtomicU64);

impl MovableClock {
    /// A clock at `start`.
    pub fn new(start: u64) -> Arc<Self> {
        Arc::new(Self(AtomicU64::new(start)))
    }

    /// Moves the clock to `time`.
    pub fn set(&self, time: u64) {
        self.0.store(time, Ordering::SeqCst);
    }
}

impl Clock for MovableClock {
    fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

/// The names that ran, in order.
pub fn ran(ran: &Ran) -> Vec<String> {
    ran.lock().expect("unpoisoned").clone()
}

/// The vendored task-state enums.
pub mod bridge;
pub mod durable;
pub mod kill_points;
pub mod planted;
pub mod task_states;

/// The reference's JSON form of record's writes: `{ kind, record }` each.
pub fn writes_json(writes: &[lugos_core::ApprovalWrite]) -> Value {
    Value::Array(
        writes
            .iter()
            .map(|write| match write {
                lugos_core::ApprovalWrite::Ok(record) => json!({ "kind": "ok", "record": record }),
                lugos_core::ApprovalWrite::Conflict(record) => {
                    json!({ "kind": "conflict", "record": record })
                }
            })
            .collect(),
    )
}

/// The reference's JSON form of a resume readiness, without the save port.
pub fn readiness_json(readiness: &lugos_hitl::ResumeReadiness) -> Value {
    use lugos_hitl::ResumeReadiness as R;
    match readiness {
        R::Ready { resume, approvals, version, .. } => {
            json!({ "ready": true, "resume": resume, "approvals": approvals, "version": version })
        }
        R::Pending { pending } => json!({ "ready": false, "pending": pending }),
        R::Claimed => json!({ "ready": false, "reason": "claimed" }),
        R::Missing => json!({ "ready": false, "reason": "missing" }),
        R::Unrecorded { requests } => {
            json!({ "ready": false, "reason": "unrecorded", "requests": requests })
        }
        R::Ended { end } => json!({ "ready": false, "reason": "ended", "end": end }),
        _ => Value::Null,
    }
}

/// A tool written in the test that needs approval: it records each input it runs with and
/// returns `output`.
pub struct Stub {
    pub name: String,
    pub description: String,
    pub schema: Value,
    pub effect: Effect,
    pub output: Value,
    pub inputs: Arc<Mutex<Vec<Value>>>,
}

impl Stub {
    /// A tool named `name` with an object schema, effect `external`, returning `"<name> done"`.
    pub fn new(name: &str) -> Self {
        Self {
            name: name.to_owned(),
            description: format!("Runs {name}."),
            schema: json!({ "type": "object" }),
            effect: Effect::External,
            output: json!(format!("{name} done")),
            inputs: Arc::default(),
        }
    }

    /// The same tool with `effect`.
    pub fn effect(mut self, effect: Effect) -> Self {
        self.effect = effect;
        self
    }

    /// The same tool with `description`.
    pub fn described(mut self, description: &str) -> Self {
        description.clone_into(&mut self.description);
        self
    }

    /// The same tool recording its inputs in `inputs`.
    pub fn recording(mut self, inputs: &Arc<Mutex<Vec<Value>>>) -> Self {
        self.inputs = Arc::clone(inputs);
        self
    }

    /// As a tool.
    pub fn tool(self) -> Arc<dyn Tool> {
        Arc::new(self)
    }
}

impl Tool for Stub {
    fn spec(&self) -> ToolSpec {
        from_json(
            json!({ "name": self.name, "description": self.description, "inputSchema": self.schema }),
        )
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(true)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.inputs.lock().expect("unpoisoned").push(input);
        future::ready(Ok(ToolOutput::Value(self.output.clone()))).boxed()
    }
}

/// The inputs a stub ran with.
pub fn inputs(inputs: &Arc<Mutex<Vec<Value>>>) -> Vec<Value> {
    inputs.lock().expect("unpoisoned").clone()
}

/// An agent named `name` over `tools`, a scripted model playing `turns`, the step limit
/// `max_steps`, and ids `<prefix>N`; the system clock unless `clock`.
pub fn agent(
    name: &str,
    tools: Vec<Arc<dyn Tool>>,
    model: Arc<dyn lugos_core::ModelPort>,
    max_steps: u64,
    prefix: &str,
) -> Agent {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options.tools = tools;
    options.clock = Some(Arc::new(fixed_clock(0, 0)));
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    define_agent(model, Budget::new(max_steps), options).expect("a valid agent")
}

/// A turn read from its JSON parts.
pub fn turn(parts: Value) -> Vec<ModelStreamPart> {
    from_json(parts)
}

/// A desk over `store` and `clock`.
pub fn desk(
    store: Arc<dyn lugos_core::ApprovalStore>,
    clock: Arc<dyn Clock>,
) -> lugos_hitl::ApprovalDesk {
    lugos_hitl::create_approvals(lugos_hitl::DeskOptions::new(store, clock)).expect("a valid desk")
}

/// An answer by `actor`, from its JSON form (`{ "answer": … }`).
pub fn answer(actor: &str, answer: Value) -> lugos_hitl::AnswerInput {
    let mut input = answer;
    input["actor"] = json!(actor);
    from_json(input)
}

/// The tool results among `events`.
pub fn results(events: &[AgentEvent]) -> Vec<lugos_core::ToolResult> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolResult { result, .. } => Some(result.clone()),
            _ => None,
        })
        .collect()
}

/// Resumes a ready run with its state and answers; panics unless ready.
pub fn resume(agent: &Agent, readiness: &lugos_hitl::ResumeReadiness) -> Vec<AgentEvent> {
    let lugos_hitl::ResumeReadiness::Ready { resume, approvals, .. } = readiness else {
        panic!("not ready: {}", readiness_json(readiness))
    };
    collect(agent.resume(resume, approvals.clone(), RunOptions::default()))
}

/// Whether `error` is a `LugosConfigError`.
pub fn is_config_error(error: &BoxError) -> bool {
    error
        .downcast_ref::<lugos_core::LugosError>()
        .is_some_and(|error| error.code == lugos_core::ErrorCode::ConfigInvalid)
}
