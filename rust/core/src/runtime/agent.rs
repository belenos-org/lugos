// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Agents: their definition, and the start of their runs.

use super::clock::SystemClock;
use super::ids::RandomIds;
use super::run_handle::{Emitter, RunHandle};
use super::run_loop::{Loop, run_loop};
use crate::domain::budget::Budget;
use crate::domain::content::parts_problem;
use crate::domain::decision::{ApprovalAnswer, ApprovalRequest, Approvals, HookName};
use crate::domain::errors::LugosError;
use crate::domain::json::JsonSchema;
use crate::domain::messages::{Message, RunInput};
use crate::domain::model_call::{ResponseFormat, ToolChoice};
use crate::domain::run_state::{
    CheckpointPoint, RunConversation, RunState, SerializedRunState, Setup, StreamText,
    initial_run_state, restore_run_state,
};
use crate::domain::transition::{Recovering, Start};
use crate::ports::BoxError;
use crate::ports::clock::Clock;
use crate::ports::conversation_store::ConversationStore;
use crate::ports::ids::IdGen;
use crate::ports::middleware::Middleware;
use crate::ports::model::ModelPort;
use crate::ports::run_store::SavePort;
use crate::ports::signal::AbortSignal;
use crate::ports::tool::Tool;
use futures::FutureExt;
use futures::channel::oneshot;
use futures::future::BoxFuture;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::sync::Arc;

/// Checks a parsed structured answer: the valid value, or the issues sent back to the model. An
/// error fails the run.
pub type OutputCheck = Arc<
    dyn Fn(Value) -> BoxFuture<'static, Result<Result<Value, Vec<String>>, BoxError>> + Send + Sync,
>;

/// The schema of a structured answer: the JSON Schema the model is asked to follow, and the
/// check of the parsed answer (lugos ships no JSON Schema validator).
#[derive(Clone)]
pub struct OutputSchema {
    /// The JSON Schema sent with each model request.
    pub schema: JsonSchema,
    /// The check of the parsed answer.
    pub check: OutputCheck,
}

impl OutputSchema {
    /// A schema whose answers are checked by `check`.
    pub fn new<F>(schema: JsonSchema, check: F) -> Self
    where
        F: Fn(Value) -> Result<Value, Vec<String>> + Send + Sync + 'static,
    {
        Self {
            schema,
            check: Arc::new(move |value| futures::future::ready(Ok(check(value))).boxed()),
        }
    }

    /// A schema whose answers are valid when they deserialize as `T`; a serde failure is the
    /// one issue.
    #[must_use]
    pub fn of<T: DeserializeOwned>(schema: JsonSchema) -> Self {
        Self::new(schema, |value| match serde_json::from_value::<T>(value.clone()) {
            Ok(_) => Ok(value),
            Err(error) => Err(vec![error.to_string()]),
        })
    }
}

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
    /// With it, the final answer is JSON that the schema checks, and it becomes the output.
    pub output: Option<OutputSchema>,
    /// Applies to every model request; `Auto` by default, or `Required` with `end_on`.
    pub tool_choice: Option<ToolChoice>,
    /// The end tool: its returned value, once `after_tool` lets it through, ends the run as its
    /// output. The run is then in tool-only answer mode: no text event, and a reply without
    /// tool calls fails with `tool_call_missing`.
    pub end_on: Option<String>,
    /// `Held` emits a reply's text as one `text.delta` once `after_model` proceeds, and nothing
    /// otherwise; `Live` by default, and never `Live` with `end_on`.
    pub stream_text: Option<StreamText>,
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
            output: None,
            tool_choice: None,
            end_on: None,
            stream_text: None,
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
    /// Replaces the agent's model for this run only; it must have the same id.
    pub model: Option<Arc<dyn ModelPort>>,
    /// Loads the conversation's last exchanges before a new run, and appends the run's exchange
    /// when it ends with `end`. A resume never loads, and appends under the id its state carries.
    pub conversation: Option<Conversation>,
    /// Makes the run durable: it writes its record at each save point through the port; a
    /// checkpoint resumes only with it.
    pub durable: Option<Arc<dyn SavePort>>,
}

impl<C> RunOptions<C> {
    /// The options of a run with `context` and no signal.
    pub fn new(context: C) -> Self {
        Self::shared(Arc::new(context))
    }

    /// The options of a run with a `context` shared with its caller, and no signal.
    pub fn shared(context: Arc<C>) -> Self {
        Self { context, signal: None, model: None, conversation: None, durable: None }
    }
}

/// The conversation of a run: its store, its id (a resume may leave it to its state), and how
/// many of the last exchanges a new run loads (10 by default).
#[non_exhaustive]
pub struct Conversation {
    /// The store.
    pub store: Arc<dyn ConversationStore>,
    /// The conversation's id.
    pub id: Option<String>,
    /// How many of the last exchanges a new run loads; at least 1.
    pub last: usize,
}

impl Conversation {
    /// The conversation `id` in `store`, loading the last 10 exchanges.
    pub fn new(store: Arc<dyn ConversationStore>, id: Option<String>) -> Self {
        Self { store, id, last: 10 }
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
    pub(crate) check: Option<OutputCheck>,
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

    /// Starts a run on `input`, a text or the parts of the user message; nothing happens until
    /// its handle is polled.
    ///
    /// # Errors
    ///
    /// A `config_invalid` error for a faulty part, naming its index and rule, a per-run model of
    /// another id, or a conversation without an id or with `last` 0.
    pub fn run(
        &self,
        input: impl Into<RunInput>,
        options: RunOptions<C>,
    ) -> Result<RunHandle, LugosError> {
        check_model(&self.0.model, &options)?;
        let input = input.into();
        if let Some(problem) = match &input {
            RunInput::Parts(parts) => parts_problem(parts, "run input"),
            RunInput::Text(_) => None,
        } {
            return Err(LugosError::config(problem));
        }
        let definition = &self.0;
        let mut messages = Vec::new();
        if let Some(instructions) = &definition.instructions {
            messages.push(Message::System { content: instructions.clone() });
        }
        messages.push(Message::User { content: input.parts() });
        let mut state = initial_run_state(&definition.name, messages, definition.setup.clone());
        if let Some(conversation) = &options.conversation {
            match &conversation.id {
                Some(id) if !id.is_empty() => {
                    state.conversation = Some(RunConversation { id: id.clone(), input });
                }
                _ => {
                    return Err(LugosError::config(
                        "a new run with a conversation needs a conversation.id",
                    ));
                }
            }
        }
        self.start(state, None, options)
    }

    /// Continues an interrupted run from its state, with an answer in `approvals` for each of its
    /// requests; nothing happens until its handle is polled.
    ///
    /// # Errors
    ///
    /// A `config_invalid` error for a state of another version, a request no answer fits, a
    /// conversation of another id than the state's, a checkpoint without `durable`, or the
    /// errors of [`Agent::run`].
    pub fn resume(
        &self,
        state: &SerializedRunState,
        approvals: Approvals,
        options: RunOptions<C>,
    ) -> Result<RunHandle, LugosError> {
        check_model(&self.0.model, &options)?;
        if state.version != 1 {
            return Err(LugosError::config(
                "a resumed run takes no input and a state of version 1",
            ));
        }
        if let Some(unfit) = state.approvals.iter().find(|r| !fits(r, approvals.get(&r.request_id)))
        {
            let message = format!("no answer to approval request {} fits it", unfit.request_id);
            return Err(LugosError::config(message));
        }
        if let Some(unread) = state.approvals.iter().find(|r| !readable(r, &approvals)) {
            let id = &unread.request_id;
            let message = format!("the input approval request {id} holds cannot be read back");
            return Err(LugosError::config(message));
        }
        if let Some(saved) = state.conversation.as_ref().map(|conversation| &conversation.id) {
            let given = options.conversation.as_ref().map(|c| c.id.as_ref().unwrap_or(saved));
            if given != Some(saved) {
                let message = format!("resume conversation {saved} with conversation: {{ store }}");
                return Err(LugosError::config(message));
            }
        }
        if state.saved.is_some() && options.durable.is_none() {
            let message = "a checkpoint resumes only with durable, whose journal it needs";
            return Err(LugosError::config(message));
        }
        let definition = &self.0;
        let restored = restore_run_state(&definition.name, state, definition.setup.clone());
        let point = state.saved.as_ref().map(|saved| saved.point);
        self.start(restored, Some((state.run_id.clone(), approvals, point)), options)
    }

    /// Starts the run of `state`, a new one or one `resumed` with its id, answers and checkpoint.
    fn start(
        &self,
        mut state: RunState,
        resumed: Option<(String, Approvals, Option<CheckpointPoint>)>,
        options: RunOptions<C>,
    ) -> Result<RunHandle, LugosError> {
        let definition = Arc::clone(&self.0);
        let model = options.model.clone().unwrap_or_else(|| Arc::clone(&definition.model));
        if options.conversation.as_ref().is_some_and(|conversation| conversation.last < 1) {
            return Err(LugosError::config("conversation.last must be a positive integer, not 0"));
        }
        if let Some(durable) = &options.durable {
            state.journal = durable.journal().to_vec();
        }
        state.setup.durable = options.durable.is_some();
        let events = Emitter::default();
        let emitter = events.clone();
        let (residual, left) = oneshot::channel();
        let driver = async move {
            let signal = options.signal.clone().unwrap_or_default();
            let ids = &definition.ids;
            let (run_id, approvals, point) = match resumed {
                Some((run_id, approvals, point)) => (run_id, Some(approvals), point),
                None => (ids.next_id(), None, None),
            };
            let mut start = Start::new(run_id, definition.clock.now(), model.id());
            start.approvals = approvals;
            start.recovering = point.map(|point| Recovering { point, message_id: ids.next_id() });
            start.aborted = signal.is_aborted();
            let shell = Loop::new(definition, model, state, options, signal);
            residual.send(run_loop(shell, start, &emitter).await).ok();
        };
        Ok(RunHandle::new(driver.boxed(), events, left))
    }
}

/// Refuses a per-run model whose id is not the agent's, before any other check (the reference's
/// order).
fn check_model<C>(model: &Arc<dyn ModelPort>, options: &RunOptions<C>) -> Result<(), LugosError> {
    match &options.model {
        Some(run_model) if run_model.id() != model.id() => {
            let message =
                format!("a per-run model must have the id {}, not {}", model.id(), run_model.id());
            Err(LugosError::config(message))
        }
        _ => Ok(()),
    }
}

/// Whether an answer fits its request: an elicitation is approved with `content` and no `input`,
/// or denied; any other request takes neither `content` nor `action`, and the retry of an unknown
/// outcome, which keeps its idempotency key, takes no `input`.
fn fits(request: &ApprovalRequest, answer: Option<&ApprovalAnswer>) -> bool {
    let asks = request.elicitation.is_some();
    match answer {
        Some(ApprovalAnswer::Approved { input, content }) if asks => {
            input.is_none() && content.is_some()
        }
        Some(ApprovalAnswer::Approved { input, content }) => {
            content.is_none() && (request.outcome_unknown.is_none() || input.is_none())
        }
        Some(ApprovalAnswer::Denied { action, .. }) => asks || action.is_none(),
        None => false,
    }
}

/// Whether the input an approved request holds can be read back. The model's never replaces one
/// that cannot, which a human may have edited.
fn readable(request: &ApprovalRequest, approvals: &Approvals) -> bool {
    let approved = matches!(
        approvals.get(&request.request_id),
        Some(ApprovalAnswer::Approved { input: None, .. })
    );
    let call = request.call.as_ref().filter(|_| approved);
    call.is_none_or(|call| serde_json::from_str::<Value>(&call.input).is_ok())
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
    let AgentOptions {
        name,
        instructions,
        tools,
        max_parallel_tools,
        middleware,
        clock,
        ids,
        output,
        tool_choice,
        end_on,
        stream_text,
    } = options;
    if end_on.is_some() && output.is_some() {
        let message = "endOn and output exclude each other: the end tool gives the output";
        return Err(LugosError::config(message));
    }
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
    let default_choice = if end_on.is_none() { ToolChoice::Auto } else { ToolChoice::Required };
    setup.tool_choice = tool_choice.unwrap_or(default_choice);
    // A run that must call a tool can only end through an end tool, which `None` cannot call.
    let excluded = if end_on.is_none() { ToolChoice::Required } else { ToolChoice::None };
    if setup.tool_choice == excluded {
        let message = "toolChoice 'required' needs endOn, and 'none' excludes it";
        return Err(LugosError::config(message));
    }
    if let ToolChoice::Tool(named) = &setup.tool_choice {
        if Some(&named.name) != end_on.as_ref() {
            let message = format!("toolChoice may name only the end tool, not {}", named.name);
            return Err(LugosError::config(message));
        }
    }
    if let Some(end) = end_on.as_ref().filter(|end| !names.contains(end)) {
        return Err(LugosError::config(format!("endOn names an unknown tool: {end}")));
    }
    setup.stream_text = match (&end_on, stream_text) {
        (Some(_), Some(StreamText::Live)) => {
            return Err(LugosError::config("streamText cannot be 'live' with endOn"));
        }
        (Some(_), _) => StreamText::None,
        (None, stream_text) => stream_text.unwrap_or_default(),
    };
    if let Some(output) = &output {
        setup.format = ResponseFormat::Json { schema: output.schema.clone() };
    }
    setup.end_on = end_on;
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
        check: output.map(|output| output.check),
    };
    Ok(Agent(Arc::new(definition)))
}
