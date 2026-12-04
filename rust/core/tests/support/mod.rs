// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
#![allow(dead_code)] // each test file uses a part of the doubles
//! The doubles of lugos-core's own tests, as the reference's `test/support/scripted-model.ts`.

use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::{self, BoxStream, StreamExt};
use lugos_core::{
    AgentOptions, BoxError, Clock, Effect, Elicitation, FinishReason, IdGen, ModelPort,
    ModelRequest, ModelStreamPart, ReportedUsage, Tool, ToolCall, ToolContext, ToolOutput,
    ToolSpec, UnifiedFinishReason,
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// A model that streams its scripted turns, one per model call, and records each request.
pub struct ScriptedModel {
    turns: Vec<Vec<ModelStreamPart>>,
    /// The requests it received, in order.
    pub requests: Mutex<Vec<ModelRequest>>,
}

impl ScriptedModel {
    /// A model whose model calls stream `turns` in order.
    pub fn new(turns: Vec<Vec<ModelStreamPart>>) -> Self {
        Self { turns, requests: Mutex::new(Vec::new()) }
    }
}

impl ModelPort for ScriptedModel {
    fn id(&self) -> &str {
        "test:scripted"
    }

    fn stream(&self, request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let mut requests = self.requests.lock().expect("the lock is not poisoned");
        let turn = self.turns.get(requests.len()).cloned();
        requests.push(request);
        // A Rust stream cannot throw: a model call past the script fails with an error part.
        let message = format!("unscripted model call {}", requests.len());
        let turn = turn.unwrap_or_else(|| {
            vec![ModelStreamPart::Error {
                error: json!({ "name": "Error", "message": message }),
                request_sent: None,
            }]
        });
        stream::iter(turn).boxed()
    }
}

impl ScriptedModel {
    /// A copy of the requests received so far.
    pub fn sent(&self) -> Vec<ModelRequest> {
        self.requests.lock().expect("the lock is not poisoned").clone()
    }
}

/// A clock that reads `start`, then advances by `step` at each reading.
pub struct FixedClock(AtomicU64, u64);

/// `fixedClock(start, step)` of the reference's support.
pub fn fixed_clock(start: u64, step: u64) -> FixedClock {
    FixedClock(AtomicU64::new(start), step)
}

impl Clock for FixedClock {
    fn now(&self) -> u64 {
        self.0.fetch_add(self.1, Ordering::SeqCst)
    }
}

/// The options every test starts from: a fixed clock and sequential ids, as `settings()`.
pub fn settings<C>(name: &str) -> AgentOptions<C> {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    options.clock = Some(Arc::new(fixed_clock(0, 1)));
    options.ids = Some(Arc::new(SequentialIds::default()));
    options
}

/// How a test tool executes.
pub type Execute<C> = Box<
    dyn Fn(Value, ToolContext<C>) -> BoxFuture<'static, Result<ToolOutput, BoxError>> + Send + Sync,
>;
/// How a test tool validates.
pub type Validate = Box<dyn Fn(Value) -> Result<Value, Vec<String>> + Send + Sync>;

/// A tool written in the test: a `read` tool described as "The <name> tool.", with an object
/// input schema, unless the fields say otherwise.
pub struct TestTool<C = ()> {
    pub spec: ToolSpec,
    pub effect: Effect,
    pub idempotent: bool,
    pub needs_approval: bool,
    /// Decides the approval from the input and context; overrides `needs_approval` when set.
    pub approval: Option<Approval<C>>,
    /// What to ask the user for the input; a call to such a tool always interrupts.
    pub elicitation: Option<Ask>,
    pub validate: Option<Validate>,
    pub execute: Execute<C>,
}

/// How a test tool decides its approval.
pub type Approval<C> = Box<dyn Fn(&Value, &ToolContext<C>) -> bool + Send + Sync>;
/// How a test tool asks the user.
pub type Ask = Box<dyn Fn(&Value) -> Elicitation + Send + Sync>;

/// A test tool whose execute is `execute`.
pub fn tool<C, F>(name: &str, execute: F) -> TestTool<C>
where
    F: Fn(Value, ToolContext<C>) -> BoxFuture<'static, Result<ToolOutput, BoxError>>
        + Send
        + Sync
        + 'static,
{
    let spec = ToolSpec {
        name: name.to_owned(),
        description: format!("The {name} tool."),
        input_schema: object(json!({ "type": "object" })),
    };
    TestTool {
        spec,
        effect: Effect::Read,
        idempotent: false,
        needs_approval: false,
        approval: None,
        elicitation: None,
        validate: None,
        execute: Box::new(execute),
    }
}

/// The object of a JSON value, as a schema.
pub fn object(value: Value) -> serde_json::Map<String, Value> {
    value.as_object().cloned().expect("an object")
}

/// A test tool that returns `value` at once.
pub fn returning<C>(name: &str, value: Value) -> TestTool<C> {
    tool(name, move |_, _| futures::future::ready(Ok(ToolOutput::Value(value.clone()))).boxed())
}

impl<C> TestTool<C> {
    /// The same tool, as the agent's options take it.
    pub fn arc(self) -> Arc<dyn Tool<C>>
    where
        C: 'static,
    {
        Arc::new(self)
    }
}

impl<C> Tool<C> for TestTool<C> {
    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn idempotent(&self) -> bool {
        self.idempotent
    }

    fn elicitation(&self, input: &Value) -> Option<Elicitation> {
        self.elicitation.as_ref().map(|ask| ask(input))
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        match &self.validate {
            Some(validate) => validate(input),
            None => Ok(input),
        }
    }

    fn needs_approval<'a>(
        &'a self,
        input: &'a Value,
        ctx: &'a ToolContext<C>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        let needs =
            self.approval.as_ref().map_or(self.needs_approval, |approve| approve(input, ctx));
        futures::future::ready(Ok(needs)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        (self.execute)(input, ctx)
    }
}

/// A turn that streams `deltas`, then finishes with `stop`, 10 input and 5 output tokens.
pub fn text(deltas: &[&str]) -> Vec<ModelStreamPart> {
    text_turn(deltas, 10, 5)
}

/// A turn that streams `deltas`, then finishes with `stop` and the given usage.
pub fn text_turn(deltas: &[&str], input_tokens: u64, output_tokens: u64) -> Vec<ModelStreamPart> {
    let usage = ReportedUsage {
        input_tokens: Some(input_tokens),
        output_tokens: Some(output_tokens),
        ..ReportedUsage::default()
    };
    let mut parts: Vec<ModelStreamPart> = deltas
        .iter()
        .map(|delta| ModelStreamPart::TextDelta { delta: (*delta).to_owned() })
        .collect();
    parts.push(ModelStreamPart::Finish {
        finish_reason: FinishReason { unified: UnifiedFinishReason::Stop, raw: None },
        usage: Some(usage),
    });
    parts
}

/// Ids `id-1`, `id-2`, … in order.
#[derive(Default)]
pub struct SequentialIds(AtomicU64);

impl IdGen for SequentialIds {
    fn next_id(&self) -> String {
        format!("id-{}", self.0.fetch_add(1, Ordering::SeqCst) + 1)
    }
}

/// A turn that calls tools, `(call_id, name, input)`, then finishes with `tool-calls`, 10 input
/// and 5 output tokens.
pub fn tool_turn(calls: &[(&str, &str, &str)]) -> Vec<ModelStreamPart> {
    let mut parts: Vec<ModelStreamPart> = calls
        .iter()
        .map(|(call_id, name, input)| {
            ModelStreamPart::ToolCall(ToolCall {
                call_id: (*call_id).to_owned(),
                name: (*name).to_owned(),
                input: (*input).to_owned(),
            })
        })
        .collect();
    parts.push(ModelStreamPart::Finish {
        finish_reason: FinishReason { unified: UnifiedFinishReason::ToolCalls, raw: None },
        usage: Some(ReportedUsage {
            input_tokens: Some(10),
            output_tokens: Some(5),
            ..ReportedUsage::default()
        }),
    });
    parts
}

#[allow(dead_code)] // each test file uses a part of the shell
pub mod shell;

#[allow(dead_code)] // each test file uses a part of the doubles
pub mod save_port;

#[allow(dead_code)] // each test file uses a part of the doubles
pub mod conversation_store;

/// The reference's `seeded` (mulberry32), as core's tests keep their own copy.
pub struct Seeded(u32);

impl Seeded {
    pub fn new(seed: u32) -> Self {
        Self(seed)
    }

    /// A float in [0, 1).
    pub fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }

    /// An integer in [`min`, `max`].
    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss)]
    pub fn int(&mut self, min: u64, max: u64) -> u64 {
        min + (self.next() * (max - min + 1) as f64).floor() as u64
    }

    /// True with the given probability.
    pub fn chance(&mut self, probability: f64) -> bool {
        self.next() < probability
    }
}
