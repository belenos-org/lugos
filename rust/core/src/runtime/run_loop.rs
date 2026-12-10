// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The shell: it executes the commands of `transition` and feeds their outcomes back as inputs,
//! until the state machine reaches a terminal event. It tells an abort from a failure by the
//! signal alone, and runs no command once the signal fired, nor once the run is finished, but
//! `emit` and `save`. It never cancels a running tool: on abort it stops waiting, and the tool
//! calls still running are handed back to the run's handle.

use super::agent::{Definition, RunOptions};
use super::run_handle::Emitter;
use crate::domain::content::parts_problem;
use crate::domain::decision::Decision;
use crate::domain::errors::{ErrorCode, LugosError, SerializableError};
use crate::domain::journal::{Save, SettledOutcome, ToolOutcome};
use crate::domain::model_call::{ModelStreamPart, PreparedRequest};
use crate::domain::run_state::{RunState, Status, initial_run_state};
use crate::domain::tool_call::Effect;
use crate::domain::transition::{
    Command, Consult, Consulted, LoopInput, RunnableToolCall, Start, step,
};
use crate::domain::usage::PartialUsage;
use crate::ports::BoxError;
use crate::ports::conversation_store::ConversationStore;
use crate::ports::ids::IdGen;
use crate::ports::middleware::StepContext;
use crate::ports::model::ModelPort;
use crate::ports::run_store::{SavePort, Written};
use crate::ports::signal::AbortSignal;
use crate::ports::tool::{Tool, ToolContext, ToolOutput};
use futures::future::{BoxFuture, Either, select};
use futures::stream::{BoxStream, FuturesUnordered, StreamExt};
use futures::{Future, FutureExt};
use serde_json::Value;
use std::collections::VecDeque;
use std::error::Error;
use std::sync::{Arc, Mutex, PoisonError};

/// What is left to do: a command, or a source of inputs still open.
enum Work {
    Command(Command),
    /// A model call's stream and the id of its parts.
    Model(BoxStream<'static, ModelStreamPart>, String),
    /// The tool calls waiting for a slot and those running.
    Pump,
}

/// The tool calls running, of every `run-tools` command.
type Running = FuturesUnordered<BoxFuture<'static, LoopInput>>;

/// A run in progress: the agent, the state, and the tool calls of every `run-tools` command
/// waiting for a slot.
pub(crate) struct Loop<C> {
    agent: Arc<Definition<C>>,
    model: Arc<dyn ModelPort>,
    state: RunState,
    context: Arc<C>,
    conversation: Option<(Arc<dyn ConversationStore>, usize)>,
    durable: Option<Arc<dyn SavePort>>,
    signal: AbortSignal,
    waiting: VecDeque<(RunnableToolCall, u64)>,
    pumping: bool,
}

impl<C: Send + Sync + 'static> Loop<C> {
    pub(crate) fn new(
        agent: Arc<Definition<C>>,
        model: Arc<dyn ModelPort>,
        state: RunState,
        options: RunOptions<C>,
        signal: AbortSignal,
    ) -> Self {
        let RunOptions { context, conversation, durable, .. } = options;
        let conversation = conversation.map(|conversation| (conversation.store, conversation.last));
        let (waiting, pumping) = (VecDeque::new(), false);
        Self { agent, model, state, context, conversation, durable, signal, waiting, pumping }
    }

    /// Feeds `input` to the state machine; its commands run before the work left.
    fn feed(&mut self, input: LoopInput, work: &mut Vec<Work>) {
        let empty = initial_run_state("", Vec::new(), self.state.setup.clone());
        let next = step(std::mem::replace(&mut self.state, empty), input);
        self.state = next.state;
        work.extend(next.commands.into_iter().rev().map(Work::Command));
    }

    /// Settles with `work`'s value, or with the input that ends it: `aborted`, or `failed`.
    async fn abortable<T>(
        &self,
        work: impl Future<Output = Result<T, BoxError>> + Unpin,
    ) -> Result<T, LoopInput> {
        let settled = select(self.signal.fired(), work).await;
        match settled {
            Either::Right((Ok(value), _)) if !self.signal.is_aborted() => Ok(value),
            Either::Right((Err(error), _)) if !self.signal.is_aborted() => {
                Err(LoopInput::Failed { error: serializable(&*error), request_sent: true })
            }
            _ => Err(LoopInput::Aborted),
        }
    }

    fn step_context(&self, step: u64) -> StepContext<C> {
        let RunState { run_id, messages, usage, .. } = &self.state;
        let context = Arc::clone(&self.context);
        let mut ctx = StepContext::new(run_id.clone(), step, messages.clone(), *usage, context);
        ctx.signal = self.signal.clone();
        ctx
    }

    /// Checks a structured answer; a check that fails fails the run, an abort stops it.
    async fn check_output(&self, value: Value) -> LoopInput {
        let Some(check) = &self.agent.check else {
            return LoopInput::OutputChecked { parsed: value.clone(), value, issues: Vec::new() };
        };
        match self.abortable(check(value.clone())).await {
            Ok(Ok(valid)) => {
                LoopInput::OutputChecked { value: valid, parsed: value, issues: vec![] }
            }
            Ok(Err(issues)) => {
                LoopInput::OutputChecked { value: value.clone(), parsed: value, issues }
            }
            Err(input) => input,
        }
    }

    /// Executes a save point: at once without a port; a port that fails fails the run.
    async fn save(&self, save: Save) -> LoopInput {
        let Some(durable) = &self.durable else { return LoopInput::Saved };
        match durable.save(save).await {
            Ok(Written::Ok) => LoopInput::Saved,
            Ok(Written::Lost) => LoopInput::LeaseLost,
            Err(error) => LoopInput::StoreFailed { message: serializable(&*error).message },
        }
    }

    /// Loads or appends a conversation; a store that fails fails the run with
    /// `conversation_failed`. An append that started is awaited whatever the signal does.
    async fn converse(&self, command: Command) -> LoopInput {
        let Some((store, last)) = &self.conversation else { return LoopInput::Aborted };
        let failed = |message: String| {
            let error = LugosError::new(ErrorCode::ConversationFailed, message);
            LoopInput::Failed { error: SerializableError::from(&error), request_sent: true }
        };
        match command {
            Command::AppendConversation { id, exchange, output } => {
                let parsed = exchange.output.clone();
                match store.append(&id, exchange).await {
                    Ok(()) => LoopInput::Appended { output, parsed },
                    Err(error) => failed(serializable(&*error).message),
                }
            }
            Command::LoadConversation { id } => {
                match self.abortable(store.load(&id, *last)).await {
                    Ok(exchanges) => LoopInput::Loaded { exchanges },
                    Err(LoopInput::Failed { error, .. }) => failed(error.message),
                    Err(input) => input,
                }
            }
            _ => LoopInput::Aborted,
        }
    }

    /// Runs a hook through the middleware in declaration order, up to the first decision other
    /// than `Proceed`. A hook that fails fails the run; on abort, the run stops waiting for it.
    async fn consult(&self, consult: Consult) -> LoopInput {
        let mut decision = Decision::Proceed;
        for middleware in &self.agent.middleware {
            let ctx = self.step_context(consult.step);
            let asked = match &consult.hook {
                Consulted::BeforeModel => middleware.before_model.as_ref().map(|hook| hook(ctx)),
                Consulted::AfterModel { reply } => {
                    middleware.after_model.as_ref().map(|hook| hook(ctx, reply.clone()))
                }
                Consulted::BeforeTool { call, .. } => {
                    middleware.before_tool.as_ref().map(|hook| hook(ctx, call.clone()))
                }
                Consulted::AfterTool { call, result, .. } => middleware
                    .after_tool
                    .as_ref()
                    .map(|hook| hook(ctx, call.clone(), result.clone())),
            };
            let Some(asked) = asked else { continue };
            match self.abortable(asked).await {
                Ok(decided) => decision = decided,
                Err(input) => return input,
            }
            if decision != Decision::Proceed {
                break;
            }
        }
        let request_id =
            matches!(decision, Decision::Interrupt { .. }).then(|| self.agent.ids.next_id());
        let effect = match &consult.hook {
            Consulted::BeforeTool { call, .. } => self.tool(&call.name).map(|tool| tool.effect()),
            _ => None,
        };
        LoopInput::Decided { consult, decision, request_id, effect }
    }

    /// Runs the `prepare_model` pipeline in declaration order: each hook gets the previous one's
    /// request. A hook that fails fails the run; on abort, the run stops waiting for it.
    async fn prepare(&self, step: u64, mut request: PreparedRequest) -> LoopInput {
        for middleware in &self.agent.middleware {
            if let Some(hook) = &middleware.prepare_model {
                match self.abortable(hook(self.step_context(step), request.clone())).await {
                    Ok(prepared) => request = prepared,
                    Err(input) => return input,
                }
            }
        }
        LoopInput::Prepared { request }
    }

    /// The next part of a model call. On abort it stops waiting, so a model that ignores the
    /// abort cannot hold the run; dropping the stream then ends the model call (divergence D-3).
    async fn next_part(
        &self,
        parts: &mut BoxStream<'static, ModelStreamPart>,
        message_id: &str,
    ) -> LoopInput {
        let next = select(self.signal.fired(), parts.next()).await;
        match next {
            _ if self.signal.is_aborted() => LoopInput::ModelAborted,
            Either::Right((Some(part), _)) => {
                LoopInput::ModelPart { message_id: message_id.to_owned(), part }
            }
            _ => LoopInput::ModelEnded,
        }
    }

    /// Starts waiting calls while fewer than `max_parallel_tools` run, then yields the next
    /// outcome to settle, and whether the pump stays open. On abort it stops waiting, so a tool
    /// that ignores the abort cannot hold the run.
    async fn pump(&mut self, running: &mut Running) -> (LoopInput, bool) {
        while let Some((call, step)) = self.waiting.pop_front() {
            let tool = self.tool(&call.name).cloned();
            let (ids, context) = (Arc::clone(&self.agent.ids), Arc::clone(&self.context));
            let ctx = ToolContext::new(context, step, call.call_id.clone(), call.key.clone());
            let durable = self.durable.is_some();
            running.push(run_tool(tool, call, ctx, self.signal.clone(), ids, durable).boxed());
            if running.len() >= self.agent.max_parallel_tools {
                break;
            }
        }
        let settled = select(self.signal.fired(), running.next()).await;
        match settled {
            Either::Right((Some(input), _)) if !self.signal.is_aborted() => {
                (input, !(running.is_empty() && self.waiting.is_empty()))
            }
            _ => (LoopInput::Aborted, false),
        }
    }

    fn tool(&self, name: &str) -> Option<&Arc<dyn Tool<C>>> {
        self.agent.tools.iter().find(|(named, _)| named == name).map(|(_, tool)| tool)
    }
}

/// Runs a run to its terminal event, handing each event to `out`; returns the tool calls still
/// running then, as one future that drives them to their end and discards their outcomes.
pub(crate) async fn run_loop<C: Send + Sync + 'static>(
    mut shell: Loop<C>,
    start: Start,
    out: &Emitter,
) -> BoxFuture<'static, ()> {
    let (mut work, mut running) = (Vec::new(), Running::new());
    shell.feed(LoopInput::Start(start), &mut work);
    while let Some(item) = work.pop() {
        let finished = shell.state.status == Status::Finished;
        let input = match item {
            Work::Command(Command::Emit(event)) => {
                out.emit(event).await;
                continue;
            }
            Work::Command(Command::Save(save)) => shell.save(save).await,
            _ if finished => continue,
            Work::Model(mut parts, message_id) => {
                let input = shell.next_part(&mut parts, &message_id).await;
                if matches!(input, LoopInput::ModelPart { .. }) {
                    work.push(Work::Model(parts, message_id));
                }
                input
            }
            Work::Pump => {
                let (input, open) = shell.pump(&mut running).await;
                if open {
                    work.push(Work::Pump);
                }
                shell.pumping = open;
                input
            }
            Work::Command(_) if shell.signal.is_aborted() => LoopInput::Aborted,
            Work::Command(Command::RunTools { step, calls }) => {
                // A begun call executes before new calls are checked.
                for call in calls {
                    match call.begun {
                        Some(_) => shell.waiting.push_front((call, step)),
                        None => shell.waiting.push_back((call, step)),
                    }
                }
                if !shell.pumping {
                    shell.pumping = true;
                    work.push(Work::Pump);
                }
                continue;
            }
            Work::Command(Command::CallModel(request)) => {
                let message_id = shell.agent.ids.next_id();
                work.push(Work::Model(shell.model.stream(request), message_id));
                continue;
            }
            Work::Command(Command::Consult(consult)) => shell.consult(consult).await,
            Work::Command(Command::PrepareModel { step, request }) => {
                shell.prepare(step, request).await
            }
            Work::Command(Command::CheckOutput { value }) => shell.check_output(value).await,
            Work::Command(command) => shell.converse(command).await,
        };
        shell.feed(input, &mut work);
    }
    async move { while running.next().await.is_some() {} }.boxed()
}

/// Validates, asks and executes one tool call; every outcome is a value.
async fn run_tool<C>(
    tool: Option<Arc<dyn Tool<C>>>,
    call: RunnableToolCall,
    ctx: ToolContext<C>,
    signal: AbortSignal,
    ids: Arc<dyn IdGen>,
    durable: bool,
) -> LoopInput {
    let (index, begun) = (call.index, call.begun.clone());
    let reported = Arc::clone(&ctx.reported);
    let outcome = match tool {
        Some(tool) => outcome(&*tool, call, ctx, signal, &*ids, durable).await,
        None => {
            let message = format!("no tool named {}", call.name);
            Err(LugosError::new(ErrorCode::ToolUnknown, message).into())
        }
    };
    let mut outcome = match outcome {
        Ok(Ok(outcome)) => outcome,
        // A durable run saves the begin of a `write` or `external` call before it executes.
        Ok(Err(call)) => return LoopInput::ToolChecked { call },
        Err(error) => {
            let error = serializable(&*error);
            ToolOutcome::Settled(SettledOutcome::Threw { error, usage: None })
        }
    };
    let used = std::mem::take(&mut *reported.lock().unwrap_or_else(PoisonError::into_inner)).1;
    *usage_of(&mut outcome) = used;
    LoopInput::ToolSettled { index, outcome, begun }
}

/// The usage slot of an outcome.
fn usage_of(outcome: &mut ToolOutcome) -> &mut Option<PartialUsage> {
    match outcome {
        ToolOutcome::Settled(
            SettledOutcome::Returned { usage, .. }
            | SettledOutcome::Attached { usage, .. }
            | SettledOutcome::Coded { usage, .. }
            | SettledOutcome::Threw { usage, .. },
        )
        | ToolOutcome::Invalid { usage, .. }
        | ToolOutcome::Approval { usage, .. }
        | ToolOutcome::Unknown { usage, .. } => usage,
    }
}

async fn outcome<C>(
    tool: &dyn Tool<C>,
    call: RunnableToolCall,
    mut ctx: ToolContext<C>,
    signal: AbortSignal,
    ids: &dyn IdGen,
    durable: bool,
) -> Result<Result<ToolOutcome, RunnableToolCall>, BoxError> {
    // A call that may have run is neither validated nor executed: `transition` decides.
    if call.unknown {
        let (effect, idempotent) = (tool.effect(), tool.idempotent());
        return Ok(Ok(ToolOutcome::Unknown {
            request_id: ids.next_id(),
            effect,
            idempotent,
            usage: None,
        }));
    }
    let input = match tool.validate(call.input.clone()) {
        Ok(input) => input,
        Err(issues) => return Ok(Ok(ToolOutcome::Invalid { issues, usage: None })),
    };
    (ctx.answer, ctx.carry, ctx.signal) = (call.answer.clone(), call.carry.clone(), signal);
    if !call.approved && call.begun.is_none() {
        let elicitation = tool.elicitation(&input);
        // Only `execute` may report usage: the approval predicate's reports are ignored.
        let open = std::mem::replace(&mut ctx.reported, Arc::new(Mutex::new((false, None))));
        let asks = elicitation.is_some() || tool.needs_approval(&input, &ctx).await?;
        ctx.reported = open;
        if asks {
            let (request_id, effect) = (ids.next_id(), tool.effect());
            return Ok(Ok(ToolOutcome::Approval {
                request_id,
                effect,
                elicitation,
                carry: None,
                usage: None,
            }));
        }
    }
    if durable && tool.effect() != Effect::Read && call.begun.is_none() {
        return Ok(Err(call));
    }
    Ok(Ok(match tool.execute(input, ctx).await? {
        ToolOutput::Value(value) => {
            ToolOutcome::Settled(SettledOutcome::Returned { value, usage: None })
        }
        ToolOutput::Error(error) => {
            let (code, message) = (error.code, error.message);
            ToolOutcome::Settled(SettledOutcome::Coded { code, message, usage: None })
        }
        // Faulty tool content fails the tool call as the reference's `TypeError` does.
        ToolOutput::Content { content, output } => match parts_problem(&content, "tool content") {
            Some(message) => {
                let error = SerializableError { name: "TypeError".to_owned(), message, code: None };
                ToolOutcome::Settled(SettledOutcome::Threw { error, usage: None })
            }
            None => {
                let value = output;
                ToolOutcome::Settled(SettledOutcome::Attached { value, content, usage: None })
            }
        },
        // A returned ask interrupts like a static elicitation; `after_tool` never sees it.
        ToolOutput::Elicitation(asked) => ToolOutcome::Approval {
            request_id: ids.next_id(),
            effect: tool.effect(),
            elicitation: Some(asked.elicitation),
            carry: asked.carry,
            usage: None,
        },
    }))
}

/// An error as an event carries it: a [`LugosError`] keeps its name and code; any other error is
/// an `Error` with its text (its type name is the host's, divergence D-1).
fn serializable(error: &(dyn Error + 'static)) -> SerializableError {
    match error.downcast_ref::<LugosError>() {
        Some(error) => SerializableError::from(error),
        None => {
            SerializableError { name: "Error".to_owned(), message: error.to_string(), code: None }
        }
    }
}
