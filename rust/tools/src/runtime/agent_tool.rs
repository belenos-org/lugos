// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! `agent_tool` (ADR 0016, section 11): a child agent run inside a tool call, with ids derived from
//! the call's idempotency key, its usage reported to the parent and its interrupts as a returned
//! ask.

use crate::domain::child_run::{answers_of, read_carry, stopped};
use crate::domain::todos::object;
use futures::FutureExt;
use futures::StreamExt;
use futures::future::{BoxFuture, Either, pending, select};
use lugos_core::{
    AbortController, AbortSignal, Agent, AgentEvent, BoxError, Effect, IdGen, LugosError,
    PartialUsage, RunHandle, RunOptions, RunResult, Tool, ToolContext, ToolOutput, ToolSpec,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

/// Builds the child agent from the ids it is given, which it passes as its `ids`.
pub type ChildFactory<CC> =
    Arc<dyn Fn(Arc<dyn IdGen>) -> Result<Agent<CC>, LugosError> + Send + Sync>;

/// Maps the parent's tool context to the child's context.
pub type ChildContext<C, CC> = Arc<dyn Fn(&ToolContext<C>) -> Arc<CC> + Send + Sync>;

/// Maps the child's result to the tool's value.
pub type ChildOutput = Arc<dyn Fn(&RunResult) -> Value + Send + Sync>;

/// Receives every child event; an error stops the child and fails the tool call.
pub type OnEvent = Arc<dyn Fn(&AgentEvent) -> Result<(), BoxError> + Send + Sync>;

/// What [`agent_tool`] needs: build it with [`AgentToolOptions::new`] (the child shares the
/// parent's context) or [`AgentToolOptions::mapped`], then assign the optional fields. `effect` is
/// required: the caller knows what the child's tools do. `child` builds the child agent from the
/// `IdGen` it is given, which it passes as `ids`, so that the child's run id, and its tools'
/// idempotency keys, derive from the parent call's. `output` maps the child's result to the
/// tool's value (default: its output); `on_event` receives every child event, which the parent's
/// stream never holds. An `on_event` that fails aborts the child, whose usage is still reported,
/// and the tool call fails with the error.
#[non_exhaustive]
pub struct AgentToolOptions<C = (), CC = C> {
    /// The tool's name.
    pub name: String,
    /// What the subagent does, for the model.
    pub description: String,
    /// What the child's tools do to the world.
    pub effect: Effect,
    /// Builds the child agent.
    pub child: ChildFactory<CC>,
    /// The child's context.
    pub context: ChildContext<C, CC>,
    /// The tool's value, from the child's result.
    pub output: Option<ChildOutput>,
    /// Receives every child event.
    pub on_event: Option<OnEvent>,
}

impl<C> AgentToolOptions<C, C> {
    /// The options of an agent tool whose child runs with the parent's context.
    pub fn new<F>(
        name: impl Into<String>,
        description: impl Into<String>,
        effect: Effect,
        child: F,
    ) -> Self
    where
        F: Fn(Arc<dyn IdGen>) -> Result<Agent<C>, LugosError> + Send + Sync + 'static,
    {
        let context: ChildContext<C, C> = Arc::new(|ctx| Arc::clone(&ctx.context));
        Self::with(name.into(), description.into(), effect, Arc::new(child), context)
    }
}

impl<C, CC> AgentToolOptions<C, CC> {
    /// The options of an agent tool whose child runs with the context `context` maps from the
    /// parent's tool context.
    pub fn mapped<F, M>(
        name: impl Into<String>,
        description: impl Into<String>,
        effect: Effect,
        child: F,
        context: M,
    ) -> Self
    where
        F: Fn(Arc<dyn IdGen>) -> Result<Agent<CC>, LugosError> + Send + Sync + 'static,
        M: Fn(&ToolContext<C>) -> CC + Send + Sync + 'static,
    {
        let context: ChildContext<C, CC> = Arc::new(move |ctx| Arc::new(context(ctx)));
        Self::with(name.into(), description.into(), effect, Arc::new(child), context)
    }

    fn with(
        name: String,
        description: String,
        effect: Effect,
        child: ChildFactory<CC>,
        context: ChildContext<C, CC>,
    ) -> Self {
        Self { name, description, effect, child, context, output: None, on_event: None }
    }
}

/// The child's ids: `<idempotency key>:<segment>/<n>`.
struct ChildIds(String, AtomicU64);

impl IdGen for ChildIds {
    fn next_id(&self) -> String {
        format!("{}/{}", self.0, self.1.fetch_add(1, Ordering::SeqCst))
    }
}

struct AgentTool<C, CC>(Arc<AgentToolOptions<C, CC>>);

/// Returns a tool that runs the child agent on the model's `task`; the parent's abort aborts the
/// child. A child that ends gives its output; one that stops otherwise or fails gives
/// `tool_failed`; one that is interrupted gives a returned ask whose `carry` holds its state, and
/// the call runs again on an approved resume. The usage of each child segment is reported to the
/// parent's budget.
pub fn agent_tool<C, CC>(options: AgentToolOptions<C, CC>) -> Arc<dyn Tool<C>>
where
    C: Send + Sync + 'static,
    CC: Send + Sync + 'static,
{
    Arc::new(AgentTool(Arc::new(options)))
}

impl<C: Send + Sync + 'static, CC: Send + Sync + 'static> Tool<C> for AgentTool<C, CC> {
    fn spec(&self) -> ToolSpec {
        let task = "The task, with everything the subagent needs to know.";
        let schema = json!({
            "type": "object",
            "properties": { "task": { "type": "string", "description": task } },
            "required": ["task"],
            "additionalProperties": false,
        });
        let (name, description) = (self.0.name.clone(), self.0.description.clone());
        ToolSpec { name, description, input_schema: object(schema) }
    }

    fn effect(&self) -> Effect {
        self.0.effect
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        match input.get("task") {
            Some(Value::String(task)) => Ok(json!({ "task": task })),
            _ => Err(vec!["the input must be an object with a string task".to_owned()]),
        }
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let options = Arc::clone(&self.0);
        async move {
            let carried = match ctx.carry.as_ref().map(read_carry).transpose() {
                Ok(carried) => carried,
                Err(failed) => return Ok(failed),
            };
            let round = carried.as_ref().map_or(0, |carried| carried.round);
            let prefix = format!("{}:{round}", ctx.idempotency_key);
            let agent = (options.child)(Arc::new(ChildIds(prefix, AtomicU64::new(0))))?;
            let child = AbortController::new();
            let mut run = RunOptions::shared((options.context)(&ctx));
            run.signal = Some(child.signal());
            let handle = match &carried {
                None => agent.run(input["task"].as_str().unwrap_or_default(), run)?,
                Some(carried) => {
                    let answers = answers_of(&carried.state, ctx.answer.as_ref());
                    agent.resume(&carried.state, answers, run)?
                }
            };
            let (events, failure) =
                drive(handle, &ctx.signal, &child, options.on_event.as_ref()).await;
            let result = RunResult::from_events(&events);
            // An `on_event` that fails stops the child; its usage is reported all the same.
            ctx.report_usage(partial(&result));
            if let Some(error) = failure {
                return Err(error);
            }
            Ok(stopped(&options.name, &result, round).unwrap_or_else(|| {
                let value = match &options.output {
                    Some(output) => output(&result),
                    None => result.output.clone().unwrap_or(Value::Null),
                };
                ToolOutput::Value(value)
            }))
        }
        .boxed()
    }
}

/// The child's usage, as the parent's tool reports it.
fn partial(result: &RunResult) -> PartialUsage {
    let usage = result.usage;
    let mut partial = PartialUsage::default();
    (partial.input_tokens, partial.output_tokens) =
        (Some(usage.input_tokens), Some(usage.output_tokens));
    partial.cached_input_tokens = usage.cached_input_tokens;
    partial.cache_write_input_tokens = usage.cache_write_input_tokens;
    partial.reasoning_tokens = usage.reasoning_tokens;
    partial.estimated = usage.estimated.then_some(true);
    partial
}

/// Takes every child event, handing each to `on_event` until it fails; the parent's abort, or a
/// failure, aborts the child, which then ends at once.
async fn drive(
    mut handle: RunHandle,
    parent: &AbortSignal,
    child: &AbortController,
    on_event: Option<&OnEvent>,
) -> (Vec<AgentEvent>, Option<BoxError>) {
    let (mut events, mut failure, mut fired) = (Vec::new(), None, parent.fired());
    loop {
        let next = match select(fired, handle.next()).await {
            Either::Left(((), next)) => {
                child.abort();
                fired = pending().boxed();
                next.await
            }
            Either::Right((next, waiting)) => {
                fired = waiting;
                next
            }
        };
        let Some(event) = next else { break };
        if let (None, Some(on_event)) = (&failure, on_event) {
            if let Err(error) = on_event(&event) {
                failure = Some(error);
                child.abort();
            }
        }
        events.push(event);
    }
    (events, failure)
}
