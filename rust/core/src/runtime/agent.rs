// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Agents: their definition, and the start of their runs.

use super::clock::SystemClock;
use super::ids::RandomIds;
use super::run_handle::{Emitter, RunHandle};
use super::run_loop::{Loop, run_loop};
use crate::domain::budget::Budget;
use crate::domain::decision::HookName;
use crate::domain::errors::LugosError;
use crate::domain::messages::{Message, UserPart};
use crate::domain::run_state::{Setup, initial_run_state};
use crate::domain::transition::Start;
use crate::ports::clock::Clock;
use crate::ports::ids::IdGen;
use crate::ports::middleware::Middleware;
use crate::ports::model::ModelPort;
use crate::ports::signal::AbortSignal;
use crate::ports::tool::Tool;
use futures::FutureExt;
use futures::channel::oneshot;
use std::sync::Arc;

/// The options of [`define_agent`]: start from `AgentOptions::default()` and assign fields.
#[non_exhaustive]
pub struct AgentOptions<C = ()> {
    /// The agent's name, written into `run.started`.
    pub name: String,
    /// The agent's instructions, sent as the system message.
    pub instructions: Option<String>,
    /// The tools the model may call; their names are distinct.
    pub tools: Vec<Arc<dyn Tool<C>>>,
    /// The most tool calls of a run that execute at the same time; 4 by default.
    pub max_parallel_tools: usize,
    /// The hooks, consulted in this order.
    pub middleware: Vec<Middleware<C>>,
    /// The source of time; the system time when `None`.
    pub clock: Option<Arc<dyn Clock>>,
    /// The id generator; random version-4 UUIDs when `None`.
    pub ids: Option<Arc<dyn IdGen>>,
}

impl<C> Default for AgentOptions<C> {
    fn default() -> Self {
        Self {
            name: String::new(),
            instructions: None,
            tools: Vec::new(),
            max_parallel_tools: 4,
            middleware: Vec::new(),
            clock: None,
            ids: None,
        }
    }
}

/// The options of one run: the caller's own value, passed to tools and hooks, and the signal
/// that aborts the run.
#[non_exhaustive]
pub struct RunOptions<C = ()> {
    /// The caller's own value.
    pub context: Arc<C>,
    /// Aborts the run when it fires; the run ends with `aborted` at once.
    pub signal: Option<AbortSignal>,
}

impl<C> RunOptions<C> {
    /// The options of a run with `context` and no signal.
    pub fn new(context: C) -> Self {
        Self { context: Arc::new(context), signal: None }
    }
}

impl<C: Default> Default for RunOptions<C> {
    fn default() -> Self {
        Self::new(C::default())
    }
}

/// What an agent is made of; its runs share it.
pub(crate) struct Definition<C> {
    pub(crate) name: String,
    instructions: Option<String>,
    pub(crate) model: Arc<dyn ModelPort>,
    pub(crate) tools: Vec<(String, Arc<dyn Tool<C>>)>,
    pub(crate) max_parallel_tools: usize,
    pub(crate) middleware: Vec<Middleware<C>>,
    clock: Arc<dyn Clock>,
    pub(crate) ids: Arc<dyn IdGen>,
    setup: Setup,
}

/// An immutable agent definition, made by [`define_agent`]. It holds no run state, and its
/// clones share one definition.
pub struct Agent<C = ()>(Arc<Definition<C>>);

impl<C> Clone for Agent<C> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

impl<C: Send + Sync + 'static> Agent<C> {
    /// The agent's name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.0.name
    }

    /// Starts a run on `input`; nothing happens until its handle is polled.
    pub fn run(&self, input: impl Into<String>, options: RunOptions<C>) -> RunHandle {
        let definition = Arc::clone(&self.0);
        let text = input.into();
        let events = Emitter::default();
        let emitter = events.clone();
        let (residual, left) = oneshot::channel();
        let driver = async move {
            let mut messages = Vec::new();
            if let Some(instructions) = &definition.instructions {
                messages.push(Message::System { content: instructions.clone() });
            }
            messages.push(Message::User { content: vec![UserPart::Text { text }] });
            let state = initial_run_state(&definition.name, messages, definition.setup.clone());
            let signal = options.signal.unwrap_or_default();
            let model = definition.model.id().to_owned();
            let mut start = Start::new(definition.ids.next_id(), definition.clock.now(), model);
            start.aborted = signal.is_aborted();
            let shell = Loop::new(definition, state, options.context, signal);
            residual.send(run_loop(shell, start, &emitter).await).ok();
        };
        RunHandle::new(driver.boxed(), events, left)
    }
}

/// Validates the options and returns an agent. It performs no I/O and starts nothing.
///
/// # Errors
///
/// A `config_invalid` error when `max_parallel_tools` or the step limit is 0, or when two tools
/// have the same name.
pub fn define_agent<C>(
    model: Arc<dyn ModelPort>,
    budget: Budget,
    options: AgentOptions<C>,
) -> Result<Agent<C>, LugosError> {
    let AgentOptions { name, instructions, tools, max_parallel_tools, middleware, clock, ids } =
        options;
    if max_parallel_tools < 1 {
        let message =
            format!("maxParallelTools must be a positive integer, not {max_parallel_tools}");
        return Err(LugosError::config(message));
    }
    // Token limits are `u64`: non-negative integers by their type.
    if budget.max_steps < 1 {
        let message = format!("maxSteps must be a positive integer, not {}", budget.max_steps);
        return Err(LugosError::config(message));
    }
    let mut setup = Setup::new(budget);
    setup.tools = tools.iter().map(|tool| tool.spec()).collect();
    // A later tool would silently replace an earlier one of the same name.
    let names: Vec<String> = setup.tools.iter().map(|spec| spec.name.clone()).collect();
    if let Some(twice) = names.iter().enumerate().find(|(at, name)| names[..*at].contains(name)) {
        return Err(LugosError::config(format!("two tools are named {}", twice.1)));
    }
    let hooks =
        [HookName::BeforeModel, HookName::AfterModel, HookName::BeforeTool, HookName::AfterTool];
    setup.hooks = hooks
        .into_iter()
        .filter(|hook| middleware.iter().any(|each| each.hooks().contains(hook)))
        .collect();
    setup.prepares = middleware.iter().any(|each| each.prepare_model.is_some());
    let tools = names.into_iter().zip(tools).collect();
    let clock = clock.unwrap_or_else(|| Arc::new(SystemClock));
    let ids = ids.unwrap_or_else(|| Arc::new(RandomIds::default()));
    let definition = Definition {
        name,
        instructions,
        model,
        tools,
        max_parallel_tools,
        middleware,
        clock,
        ids,
        setup,
    };
    Ok(Agent(Arc::new(definition)))
}
