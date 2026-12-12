// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The pure agent loop: every decision on run state and event order is taken here (ADR 0003).
//! The runtime's shell executes the commands and feeds their outcomes back as inputs.

use super::budget::{Budget, media_tokens, output_allowance};
use super::decision::{
    ApprovalAnswer, ApprovalRequest, Approvals, Decision, HookName, OutcomeUnknown,
};
use super::errors::SerializableError;
use super::events::{AgentEvent, StopReason};
use super::journal::{JournalEntry, RunEnd, Save, SettledOutcome, ToolOutcome};
use super::json::{exact_json_text, json_text};
use super::messages::{AssistantPart, Message, ToolPart, UserPart};
use super::model_call::{
    ModelRequest, ModelStreamPart, PreparedRequest, ResponseFormat, UnifiedFinishReason,
    message_length, request_byte_length_with, request_bytes,
};
use super::run_state::{
    CheckpointPoint, ConversationExchange, EndValue, Reply, RunState, Status, StreamText,
    serialize_run_state, serialized,
};
use super::tool_call::{Effect, ToolCall, ToolErrorCode, ToolResult, ToolResultKind};
use super::usage::{PartialUsage, ReportedUsage, Usage};
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// How a run starts: a new run, a resume with `approvals`, or a recovery from a checkpoint.
#[derive(Debug, Clone, PartialEq)]
pub struct Start {
    /// The run's id.
    pub run_id: String,
    /// When it starts, in milliseconds.
    pub at: u64,
    /// The run's signal fired before it started.
    pub aborted: bool,
    /// The answers that resume a restored state.
    pub approvals: Option<Approvals>,
    /// The id of the run's model, for `run.started`.
    pub model: String,
    /// Continues from a checkpoint.
    pub recovering: Option<Recovering>,
}

impl Start {
    /// A new run's start.
    pub fn new(run_id: impl Into<String>, at: u64, model: impl Into<String>) -> Self {
        Self {
            run_id: run_id.into(),
            at,
            aborted: false,
            approvals: None,
            model: model.into(),
            recovering: None,
        }
    }
}

/// The checkpoint a recovery continues from; `message_id` is for the kept reply's held text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recovering {
    /// The checkpoint's save point.
    pub point: CheckpointPoint,
    /// The id of the kept reply's parts.
    pub message_id: String,
}

/// A fact fed to [`transition`]: something that happened. Ids and times arrive here as values.
#[derive(Debug, Clone, PartialEq)]
pub enum LoopInput {
    /// The run starts.
    Start(Start),
    /// A part of the model's stream.
    ModelPart {
        /// The id of the model call's parts.
        message_id: String,
        /// The part.
        part: ModelStreamPart,
    },
    /// The model's stream ended.
    ModelEnded,
    /// A model call, a hook, the output validator or the conversation store failed.
    Failed {
        /// The error.
        error: SerializableError,
        /// Whether a model call's request was sent; a failed one that was is charged.
        request_sent: bool,
    },
    /// The output validator's answer, valid when it has no issue, with the `parsed` JSON it got.
    OutputChecked {
        /// The validated value.
        value: Value,
        /// The JSON it was given.
        parsed: Value,
        /// The issues.
        issues: Vec<String>,
    },
    /// The run's signal fired during a model call.
    ModelAborted,
    /// The run's signal fired outside a model call.
    Aborted,
    /// A tool call settled.
    ToolSettled {
        /// Its index in the batch.
        index: usize,
        /// How it settled.
        outcome: ToolOutcome,
        /// The journal entry saved before the call executed.
        begun: Option<JournalEntry>,
    },
    /// A `write` or `external` tool call of a durable run passed its checks.
    ToolChecked {
        /// The call.
        call: RunnableToolCall,
    },
    /// The middleware decided; an interrupt carries its request id and, for `before_tool`, the
    /// tool's effect.
    Decided {
        /// What was asked.
        consult: Consult,
        /// The decision.
        decision: Decision,
        /// The id of an interrupt's request.
        request_id: Option<String>,
        /// The tool's effect.
        effect: Option<Effect>,
    },
    /// The conversation store loaded the history.
    Loaded {
        /// The exchanges, in append order.
        exchanges: Vec<ConversationExchange>,
    },
    /// The `prepare_model` pipeline returned this request.
    Prepared {
        /// The request.
        request: PreparedRequest,
    },
    /// The conversation store appended the exchange.
    Appended {
        /// The run's output.
        output: Value,
        /// The output as JSON data.
        parsed: Value,
    },
    /// The save in flight was applied.
    Saved,
    /// Another execution holds the run.
    LeaseLost,
    /// The run store failed.
    StoreFailed {
        /// What went wrong.
        message: String,
    },
}

/// A tool call the shell must validate and execute; `index` is its place in the batch. Unless it
/// is `approved`, the shell first asks the tool's `needs_approval` and `elicitation`.
#[derive(Debug, Clone, PartialEq)]
pub struct RunnableToolCall {
    /// An approver allowed it.
    pub approved: bool,
    /// The content of an approved elicitation; `Some(Value::Null)` is a value.
    pub answer: Option<Value>,
    /// The elicitation's opaque state.
    pub carry: Option<Value>,
    /// Its index in the batch.
    pub index: usize,
    /// The idempotency key, `runId:step:index`.
    pub key: String,
    /// The approval of an unknown outcome that allows this attempt.
    pub attempt: Option<String>,
    /// Set once its begin is saved: the shell executes it without asking again.
    pub begun: Option<JournalEntry>,
    /// The call may have run: the shell answers `Unknown` without validating or executing it.
    pub unknown: bool,
    /// The call's id.
    pub call_id: String,
    /// The tool's name.
    pub name: String,
    /// The parsed input, or the approver's edit.
    pub input: Value,
}

/// A request to run one hook through the middleware chain; `step` is the step it belongs to.
#[derive(Debug, Clone, PartialEq)]
pub struct Consult {
    /// The step.
    pub step: u64,
    /// The hook and what it sees.
    pub hook: Consulted,
}

/// The hook a [`Consult`] runs, with what it sees.
#[derive(Debug, Clone, PartialEq)]
pub enum Consulted {
    /// Before a model call.
    BeforeModel,
    /// After a model reply.
    AfterModel {
        /// The reply, as an assistant message.
        reply: Message,
    },
    /// Before a tool call runs.
    BeforeTool {
        /// Its index in the batch.
        index: usize,
        /// The call.
        call: ToolCall,
    },
    /// After a tool call settles.
    AfterTool {
        /// Its index in the batch.
        index: usize,
        /// The call.
        call: ToolCall,
        /// Its result.
        result: ToolResult,
        /// The end tool's returned value, kept only if `after_tool` proceeds.
        end: Option<Value>,
    },
}

impl Consulted {
    /// The hook's name.
    #[must_use]
    pub fn name(&self) -> HookName {
        match self {
            Self::BeforeModel => HookName::BeforeModel,
            Self::AfterModel { .. } => HookName::AfterModel,
            Self::BeforeTool { .. } => HookName::BeforeTool,
            Self::AfterTool { .. } => HookName::AfterTool,
        }
    }
}

/// A request from [`transition`] to the shell. A `Save` is never abortable, and no command is
/// issued after it until it is applied. `AppendConversation` is the commit point: once started,
/// only the store's answer decides.
#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    /// Yields an event.
    Emit(AgentEvent),
    /// Writes a save point.
    Save(Save),
    /// Calls the model.
    CallModel(ModelRequest),
    /// Runs the `prepare_model` pipeline on the planned request of step `step`.
    PrepareModel {
        /// The step.
        step: u64,
        /// The planned request.
        request: PreparedRequest,
    },
    /// Validates and executes tool calls.
    RunTools {
        /// The step.
        step: u64,
        /// The calls.
        calls: Vec<RunnableToolCall>,
    },
    /// Validates the parsed final answer.
    CheckOutput {
        /// The parsed answer.
        value: Value,
    },
    /// Loads a conversation's history.
    LoadConversation {
        /// The conversation's id.
        id: String,
    },
    /// Appends the run's exchange to its conversation.
    AppendConversation {
        /// The conversation's id.
        id: String,
        /// The exchange.
        exchange: ConversationExchange,
        /// The run's output.
        output: Value,
    },
    /// Runs a hook.
    Consult(Consult),
}

/// The next state and the commands to execute, in order.
#[derive(Debug, Clone, PartialEq)]
pub struct Transition {
    /// The next state.
    pub state: RunState,
    /// The commands.
    pub commands: Vec<Command>,
}

/// The elicitation answer and carry of a resumed tool call.
#[derive(Default)]
struct Asked {
    answer: Option<Value>,
    carry: Option<Value>,
}

/// A planned model call and the usage charged for it when the provider reports none.
struct Planned {
    request: ModelRequest,
    worst_case: Usage,
}

fn emit(event: AgentEvent) -> Command {
    Command::Emit(event)
}

fn stay(state: RunState) -> Transition {
    Transition { state, commands: Vec::new() }
}

/// `first`, then the commands of `next`.
fn after(mut first: Vec<Command>, next: Transition) -> Transition {
    first.extend(next.commands);
    Transition { state: next.state, commands: first }
}

fn lugos(code: &str, message: String) -> SerializableError {
    SerializableError { name: "LugosError".to_owned(), message, code: Some(code.to_owned()) }
}

/// The pure agent loop: the next state and commands, given a state and what happened.
#[must_use]
pub fn transition(state: &RunState, input: LoopInput) -> Transition {
    step(state.clone(), input)
}

/// [`transition`] on a state the caller gives up, so that a long run does not copy its history
/// at each input.
pub(crate) fn step(mut state: RunState, input: LoopInput) -> Transition {
    match input {
        LoopInput::Saved => {
            // The held commands run up to the next save, which holds the rest in turn.
            let up_to = state
                .after
                .iter()
                .position(|command| matches!(command, Command::Save(_)))
                .map_or(state.after.len(), |at| at + 1);
            let rest = state.after.split_off(up_to);
            let commands = std::mem::replace(&mut state.after, rest);
            return Transition { state, commands };
        }
        LoopInput::LeaseLost => {
            let message = "another execution holds the run".to_owned();
            return unsaved(state, lugos("lease_lost", message), false);
        }
        LoopInput::StoreFailed { message } => {
            return unsaved(state, lugos("run_store_failed", message), true);
        }
        _ if state.status == Status::Finished => return stay(state),
        _ => {}
    }
    match input {
        LoopInput::Start(start_input) => start(state, start_input),
        LoopInput::ModelPart { message_id, part } => receive_part(state, message_id, part),
        LoopInput::ModelEnded => end_model_call(state),
        LoopInput::Failed { error, request_sent } => fail(state, error, request_sent),
        LoopInput::OutputChecked { value, parsed, issues } => {
            if issues.is_empty() {
                end(state, value, parsed)
            } else {
                fail(state, invalid_output(&issues.join("; ")), true)
            }
        }
        LoopInput::ModelAborted => {
            // The model call was sent, so it is charged like a completed one; its reply is dropped.
            let charged = charge(state);
            after(charged.commands, finish(charged.state, StopReason::Aborted, None, None))
        }
        LoopInput::Aborted => finish(state, StopReason::Aborted, None, None),
        LoopInput::Loaded { exchanges } => next_step(with_history(state, &exchanges)),
        LoopInput::Prepared { request } => prepared(state, request),
        LoopInput::Appended { output, parsed } => {
            finish(state, StopReason::End, Some(output), Some(parsed))
        }
        LoopInput::ToolChecked { call } => begin(state, call),
        LoopInput::ToolSettled { index, outcome, begun } => {
            let journaled = match (&outcome, begun) {
                (ToolOutcome::Settled(settled), Some(begun)) => {
                    Some(JournalEntry { outcome: Some(settled.clone()), ..begun })
                }
                _ => None,
            };
            let settled = settle_tool(state, index, outcome);
            // A journaled outcome reaches the run only once its settle is saved.
            match journaled {
                Some(entry) => saving(Save::Settle { entry }, settled),
                None => settled,
            }
        }
        LoopInput::Decided { consult, decision, request_id, effect } => {
            let noted = (decision != Decision::Proceed).then(|| {
                emit(AgentEvent::Decision { hook: consult.hook.name(), decision: decision.clone() })
            });
            let then = decide(state, consult, decision, request_id.unwrap_or_default(), effect);
            after(noted.into_iter().collect(), then)
        }
        LoopInput::Saved | LoopInput::LeaseLost | LoopInput::StoreFailed { .. } => stay(state),
    }
}

/// Starts a run; a new one is created at its first save point, before `run.started`.
fn start(state: RunState, input: Start) -> Transition {
    let Start { run_id, at, aborted, approvals, model, recovering } = input;
    let started = RunState { run_id: run_id.clone(), started_at: at, ..state };
    let began = AgentEvent::RunStarted { run_id, agent: started.agent.clone(), model: Some(model) };
    // A run aborted before it starts saves nothing.
    if aborted {
        let finished = AgentEvent::RunFinished { stop_reason: StopReason::Aborted, output: None };
        return ended(started, vec![began, finished]);
    }
    let resumes = approvals.is_some();
    let next = match (recovering, approvals) {
        (Some(recovering), _) => recover(started.clone(), recovering),
        (None, Some(approvals)) => resume(started.clone(), &approvals),
        (None, None) => first_step(started.clone()),
    };
    let then = after(vec![emit(began)], next);
    if resumes { then } else { checkpoint(CheckpointPoint::Created, &started, then) }
}

/// A new run's first step: a conversation run loads its history first.
fn first_step(state: RunState) -> Transition {
    match state.conversation.as_ref().map(|conversation| conversation.id.clone()) {
        None => next_step(state),
        Some(id) => Transition { state, commands: vec![Command::LoadConversation { id }] },
    }
}

/// Continues from the latest checkpoint after a process death (ADR 0008, section 5).
fn recover(state: RunState, Recovering { point, message_id }: Recovering) -> Transition {
    match point {
        CheckpointPoint::Created => first_step(state),
        CheckpointPoint::Model => {
            // The lost model call was sent: it is charged its recomputed worst case and is not a
            // step. A prepared request is not saved: the untransformed one is charged, without the
            // fit test.
            let mut budget = state.setup.budget;
            if state.setup.prepares {
                budget.max_input_tokens = None;
            }
            let worst_case =
                next_call(&state, &budget, None).map_or(state.worst_case, |call| call.worst_case);
            let step = state.step.saturating_sub(1);
            let charged = charge(RunState { worst_case, ..state });
            after(charged.commands, next_step(RunState { step, ..charged.state }))
        }
        CheckpointPoint::Reply => {
            let parts: &[AssistantPart] = match state.messages.last() {
                Some(Message::Assistant { content }) => content,
                _ => &[],
            };
            let mut reply = Reply { message_id: Some(message_id), ..Reply::default() };
            for part in parts {
                match part {
                    AssistantPart::Text { text } => reply.text.push_str(text),
                    AssistantPart::ToolCall(call) => reply.tool_calls.push(call.clone()),
                    AssistantPart::ProviderData(_) => {}
                }
            }
            continue_reply(state, reply)
        }
    }
}

/// Saves a checkpoint of `state` at `point`; the commands of `then` wait until it is applied.
fn checkpoint(point: CheckpointPoint, state: &RunState, then: Transition) -> Transition {
    saving(checkpoint_of(point, state), then)
}

/// The checkpoint of `state` at `point`.
fn checkpoint_of(point: CheckpointPoint, state: &RunState) -> Save {
    let messages = if state.setup.durable { state.messages.to_vec() } else { Vec::new() };
    Save::Checkpoint { point, state: serialized(state, Some(point), messages) }
}

/// Finishes the run with these last events.
fn ended(mut state: RunState, events: Vec<AgentEvent>) -> Transition {
    state.status = Status::Finished;
    Transition { state, commands: events.into_iter().map(emit).collect() }
}

/// Issues a save; the commands of `then` wait in the state until it is applied.
fn saving(save: Save, then: Transition) -> Transition {
    let Transition { mut state, mut commands } = then;
    commands.append(&mut state.after);
    state.after = commands;
    Transition { state, commands: vec![Command::Save(save)] }
}

/// Ends an execution whose save was fenced out or failed, without saving again; `run.started`
/// still comes first when the created save held it. A failed save still reports the usage held
/// behind it; a fenced one leaves it to the execution that holds the run (ADR 0020 §3).
fn unsaved(mut state: RunState, error: SerializableError, failed: bool) -> Transition {
    let mut events: Vec<AgentEvent> = std::mem::take(&mut state.after)
        .into_iter()
        .filter_map(|command| match command {
            Command::Emit(event @ AgentEvent::RunStarted { .. }) => Some(event),
            Command::Emit(event @ AgentEvent::Usage { .. }) if failed => Some(event),
            _ => None,
        })
        .collect();
    events.push(AgentEvent::RunError { error });
    ended(state, events)
}

/// Answers the approval requests of a restored state, then continues where the run stopped. An
/// edited input replaces the model's for the tool call only; the transcript keeps the original.
fn resume(state: RunState, approvals: &Approvals) -> Transition {
    let requests = state.requests.clone();
    let mut next =
        RunState { status: Status::Deciding, requests: Vec::new(), cleared: Vec::new(), ..state };
    if let Some(first) = requests.first().filter(|first| first.call.is_none()) {
        return match approvals.get(&first.request_id) {
            Some(ApprovalAnswer::Approved { .. }) => call_model(next),
            _ => finish(next, StopReason::Denied, None, None),
        };
    }
    let mut answers: BTreeMap<String, Asked> = BTreeMap::new();
    let mut attempts: BTreeMap<String, String> = BTreeMap::new();
    for request in &requests {
        let Some(index) = next.batch.iter().position(|call| {
            Some(&call.call_id) == request.call.as_ref().map(|call| &call.call_id)
        }) else {
            continue;
        };
        let call = next.batch[index].clone();
        match approvals.get(&request.request_id) {
            Some(ApprovalAnswer::Approved { input, content }) => {
                // An approved ask allows one attempt, as an approved retry does (ADR 0010).
                if request.outcome_unknown.is_some() || request.elicitation.is_some() {
                    attempts.insert(call.call_id.clone(), request.request_id.clone());
                }
                // A question about an edited call holds the edited input, and its retry keeps it.
                let kept = request.call.as_ref().filter(|asked| asked.input != call.input);
                // `Agent::resume` refused one that cannot be read: the model's never replaces it.
                let kept = kept.map(|asked| serde_json::from_str(&asked.input).unwrap_or_default());
                if let Some(input) = input.clone().or(kept) {
                    next.edits.insert(call.call_id.clone(), input);
                }
                // The attempt that returned an answered form is over: its begin hides no effect.
                if request.elicitation.is_some() && request.outcome_unknown.is_none() {
                    let over = key_of(&next, index);
                    next.journal.retain(|JournalEntry { key, attempt, outcome }| {
                        *key != over
                            || outcome.is_some()
                            || attempt.as_ref() == Some(&request.request_id)
                    });
                }
                let asked = Asked { answer: content.clone(), carry: request.carry.clone() };
                answers.insert(call.call_id.clone(), asked);
                next.cleared.push(index);
            }
            answer => {
                // A denied retry tells the model that the call may have run (ADR 0008, section 4).
                let reason = match answer {
                    Some(ApprovalAnswer::Denied { reason: Some(reason), .. }) => reason.clone(),
                    _ => "The approver denied this call.".to_owned(),
                };
                let result = if request.outcome_unknown.is_some() {
                    error_result(&call, ToolErrorCode::ToolOutcomeUnknown, reason)
                } else {
                    denied(&call, reason)
                };
                next = with_result(next, index, result);
            }
        }
    }
    gate(next, Some(&answers), Some(&attempts))
}

/// Starts the next step, unless the run has used all its steps; `before_model` runs first.
fn next_step(state: RunState) -> Transition {
    if state.step >= state.setup.budget.max_steps {
        return finish(state, StopReason::MaxSteps, None, None);
    }
    if !state.setup.hooks.contains(&HookName::BeforeModel) {
        return call_model(state);
    }
    let consult = Consult { step: state.step + 1, hook: Consulted::BeforeModel };
    Transition {
        state: RunState { status: Status::Deciding, ..state },
        commands: vec![Command::Consult(consult)],
    }
}

/// The next model call's request and worst case, or `None` when the worst case does not fit the
/// remaining budget. The input bound excludes `max_output_tokens`. The messages and tools are the
/// state's, or those of a prepared request.
fn next_call(
    state: &RunState,
    budget: &Budget,
    prepared: Option<&PreparedRequest>,
) -> Option<Planned> {
    let (messages, tools) = prepared.map_or((&state.messages, &state.setup.tools), |request| {
        (&request.messages, &request.tools)
    });
    let mut request = ModelRequest {
        messages: messages.clone(),
        tools: tools.clone(),
        tool_choice: state.setup.tool_choice.clone(),
        response_format: state.setup.format.clone(),
        ..ModelRequest::default()
    };
    let input_tokens = match prepared {
        None => request_bytes(&request, state.message_bytes),
        Some(_) => request_byte_length_with(&request, media_tokens(budget)),
    };
    let allowed = output_allowance(budget, &state.usage, input_tokens);
    if allowed == Some(0) {
        return None;
    }
    request.max_output_tokens = allowed;
    let worst_case =
        Usage { input_tokens, output_tokens: allowed.unwrap_or_default(), ..Usage::default() };
    Some(Planned { request, worst_case })
}

/// Calls the model, unless the call's worst case does not fit the remaining budget. With a
/// preparing middleware, the planned request goes through its pipeline first, once the budget
/// checks that do not depend on the request pass: an output token and an input token left.
fn call_model(state: RunState) -> Transition {
    if !state.setup.prepares {
        let planned = next_call(&state, &state.setup.budget, None);
        return send(state, planned);
    }
    if output_allowance(&state.setup.budget, &state.usage, 1) == Some(0) {
        return finish(state, StopReason::Budget, None, None);
    }
    let prepare = Command::PrepareModel {
        step: state.step + 1,
        request: PreparedRequest {
            messages: state.messages.clone(),
            tools: state.setup.tools.clone(),
        },
    };
    Transition { state: RunState { status: Status::Deciding, ..state }, commands: vec![prepare] }
}

/// System messages, with their indexes.
fn system_of(messages: &[Message]) -> Vec<(usize, &Message)> {
    messages
        .iter()
        .enumerate()
        .filter(|(_, message)| matches!(message, Message::System { .. }))
        .collect()
}

/// Checks a prepared request (ADR 0016, section 3), then calls the model with it: its system
/// messages unchanged, each of its tools one of the agent's specs, its worst case within budget.
fn prepared(state: RunState, request: PreparedRequest) -> Transition {
    let invented = request.tools.iter().find(|spec| !state.setup.tools.contains(spec));
    let check = if system_of(&request.messages) != system_of(&state.messages) {
        "its system messages changed".to_owned()
    } else if let Some(spec) = invented {
        format!("a tool spec is not one of the agent's: {}", spec.name)
    } else {
        let planned = next_call(&state, &state.setup.budget, Some(&request));
        let offered = request.tools.iter().map(|spec| spec.name.clone()).collect();
        return send(RunState { offered: Some(offered), ..state }, planned);
    };
    let message = format!("the prepared request is invalid: {check}");
    fail(state, lugos("request_invalid", message), true)
}

/// Sends a planned model call, the next step, or finishes with `budget` when it does not fit.
fn send(state: RunState, planned: Option<Planned>) -> Transition {
    let Some(Planned { request, worst_case }) = planned else {
        return finish(state, StopReason::Budget, None, None);
    };
    let next = RunState { status: Status::Model, step: state.step + 1, worst_case, ..state };
    let commands =
        vec![emit(AgentEvent::StepStarted { step: next.step }), Command::CallModel(request)];
    let save = checkpoint_of(CheckpointPoint::Model, &next);
    saving(save, Transition { state: next, commands })
}

fn receive_part(mut state: RunState, message_id: String, part: ModelStreamPart) -> Transition {
    let mut commands = Vec::new();
    match part {
        ModelStreamPart::ProviderData(data) => state.reply.provider_data.push(data),
        ModelStreamPart::TextDelta { delta } => {
            // Held text waits for `after_model`; in tool-only answer mode, it never reaches an
            // event.
            state.reply.text.push_str(&delta);
            if state.setup.stream_text == StreamText::Live {
                commands
                    .push(emit(AgentEvent::TextDelta { message_id: message_id.clone(), delta }));
            }
        }
        ModelStreamPart::ToolCall(call) => state.reply.tool_calls.push(call),
        ModelStreamPart::Finish { finish_reason, usage } => {
            state.reply.finish_reason = Some(finish_reason);
            if usage.is_some() {
                state.reply.usage = usage;
            }
        }
        ModelStreamPart::Error { error, request_sent } => {
            return fail(state, to_serializable_error(&error), request_sent != Some(false));
        }
    }
    state.reply.message_id = Some(message_id);
    Transition { state, commands }
}

/// The error a model stream's `error` part carries, as `run.error` does: an object's `name`,
/// `message` and string `code`; any other value as text.
fn to_serializable_error(error: &Value) -> SerializableError {
    let text = |key: &str| error.get(key).and_then(Value::as_str).map(str::to_owned);
    match (error, text("message")) {
        (Value::Object(_), Some(message)) => SerializableError {
            name: text("name").unwrap_or_else(|| "Error".to_owned()),
            message,
            code: text("code"),
        },
        _ => SerializableError {
            name: "Error".to_owned(),
            message: error.as_str().map_or_else(|| error.to_string(), str::to_owned),
            code: None,
        },
    }
}

/// Charges the current model call; the call is then over, so the state leaves `model`.
fn charge(state: RunState) -> Transition {
    let reported = state.reply.usage.map(|usage| from_reported(&usage));
    let worst_case = state.worst_case;
    let charged = charging(state, reported.unwrap_or_default(), &worst_case);
    Transition {
        state: RunState { status: Status::Deciding, reply: Reply::default(), ..charged.state },
        commands: charged.commands,
    }
}

fn from_reported(usage: &ReportedUsage) -> PartialUsage {
    PartialUsage {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        cached_input_tokens: usage.cached_input_tokens,
        cache_write_input_tokens: usage.cache_write_input_tokens,
        reasoning_tokens: usage.reasoning_tokens,
        estimated: None,
    }
}

/// Charges reported usage: each count replaced by its worst case when it is missing or not a
/// safe integer. A detail count is copied only when it is one; otherwise it is dropped, and never
/// estimated. A report marked `estimated` stays so.
fn charging(mut state: RunState, reported: PartialUsage, worst_case: &Usage) -> Transition {
    let input_tokens = counted(reported.input_tokens);
    let output_tokens = counted(reported.output_tokens);
    let usage = Usage {
        input_tokens: input_tokens.unwrap_or(worst_case.input_tokens),
        output_tokens: output_tokens.unwrap_or(worst_case.output_tokens),
        cached_input_tokens: counted(reported.cached_input_tokens),
        cache_write_input_tokens: counted(reported.cache_write_input_tokens),
        reasoning_tokens: counted(reported.reasoning_tokens),
        estimated: input_tokens.is_none()
            || output_tokens.is_none()
            || reported.estimated == Some(true),
    };
    state.usage = state.usage.add(&usage);
    Transition { state, commands: vec![emit(AgentEvent::Usage { usage })] }
}

/// A reported token count, unless it is not a safe integer: a provider is not trusted.
fn counted(tokens: Option<u64>) -> Option<u64> {
    tokens.filter(|tokens| *tokens < 1 << 53)
}

/// Ends a model call. An incomplete reply is charged, then fails the run with `model_incomplete`:
/// its text is not an answer and its tool calls do not run. A stream without `finish` is one.
fn end_model_call(state: RunState) -> Transition {
    let detail = match state.reply.finish_reason.as_ref().map(|reason| reason.unified) {
        None => Some("no finish part".to_owned()),
        Some(
            reason @ (UnifiedFinishReason::Length
            | UnifiedFinishReason::ContentFilter
            | UnifiedFinishReason::Error
            | UnifiedFinishReason::Interrupted),
        ) => Some(format!("finish reason: {}", json!(reason).as_str().unwrap_or_default())),
        Some(_) => None,
    };
    if let Some(detail) = detail {
        let message = format!("the model reply is incomplete ({detail})");
        return fail(state, lugos("model_incomplete", message), true);
    }
    let reply = state.reply.clone();
    let step = state.step;
    let consults = state.setup.hooks.contains(&HookName::AfterModel);
    let charged = charge(state);
    let then = if consults {
        let consult =
            Consult { step, hook: Consulted::AfterModel { reply: assistant_message(&reply) } };
        Transition {
            state: RunState { status: Status::Deciding, reply, ..charged.state },
            commands: vec![Command::Consult(consult)],
        }
    } else {
        after_reply(charged.state, reply)
    };
    after(charged.commands, then)
}

fn assistant_message(reply: &Reply) -> Message {
    let data = reply.provider_data.iter().cloned().map(AssistantPart::ProviderData);
    let text = (!reply.text.is_empty()).then(|| AssistantPart::Text { text: reply.text.clone() });
    let calls = reply.tool_calls.iter().cloned().map(AssistantPart::ToolCall);
    Message::Assistant { content: data.chain(text).chain(calls).collect() }
}

/// Keeps the reply, saved before its held text: its tool calls start, or the run ends with its
/// text. A structured answer is parsed here, then validated by the shell; it is never retried. In
/// tool-only answer mode, a reply without tool calls is dropped and fails with `tool_call_missing`.
fn after_reply(state: RunState, reply: Reply) -> Transition {
    if let (true, Some(end_on)) = (reply.tool_calls.is_empty(), &state.setup.end_on) {
        let message =
            format!("the reply calls no tool, and only the end tool {end_on} ends the run");
        return fail(state, lugos("tool_call_missing", message), true);
    }
    let next = with_message(state, assistant_message(&reply));
    let save = checkpoint_of(CheckpointPoint::Reply, &next);
    saving(save, continue_reply(next, reply))
}

/// Continues from a kept reply: its held text, then its tool calls or its output.
fn continue_reply(next: RunState, reply: Reply) -> Transition {
    let held = next.setup.stream_text == StreamText::Held && !reply.text.is_empty();
    let delta = held.then(|| {
        emit(AgentEvent::TextDelta {
            message_id: reply.message_id.clone().unwrap_or_default(),
            delta: reply.text.clone(),
        })
    });
    after(delta.into_iter().collect(), keep_reply(next, reply))
}

fn keep_reply(next: RunState, reply: Reply) -> Transition {
    if !reply.tool_calls.is_empty() {
        return start_tools(next, reply.tool_calls);
    }
    if next.setup.format == ResponseFormat::Text {
        let text = Value::String(reply.text);
        return end(next, text.clone(), text);
    }
    match serde_json::from_str::<Value>(&reply.text) {
        Ok(value) => Transition { state: next, commands: vec![Command::CheckOutput { value }] },
        Err(_) => fail(next, invalid_output("not valid JSON"), true),
    }
}

fn invalid_output(detail: &str) -> SerializableError {
    let message = format!("the answer is not valid output: {detail}");
    lugos("output_invalid", message)
}

/// The per-hook outcome table of a non-terminal middleware chain (ADR 0002, section 5).
fn decide(
    state: RunState,
    consult: Consult,
    decision: Decision,
    request_id: String,
    effect: Option<Effect>,
) -> Transition {
    let hook = consult.hook.name();
    if matches!(decision, Decision::Interrupt { .. })
        && matches!(hook, HookName::AfterModel | HookName::AfterTool)
    {
        let name = json!(hook);
        let message = format!("{} cannot interrupt a run", name.as_str().unwrap_or_default());
        let error = SerializableError {
            name: "LugosConfigError".to_owned(),
            message,
            code: Some("config_invalid".to_owned()),
        };
        return fail(state, error, true);
    }
    match consult.hook {
        Consulted::BeforeModel => match decision {
            Decision::Proceed => call_model(state),
            Decision::Guide { feedback } => call_model(with_feedback(state, feedback)),
            Decision::Deny { .. } => finish(state, StopReason::Denied, None, None),
            Decision::Interrupt { reason } => {
                let request = ApprovalRequest {
                    request_id,
                    reason,
                    call: None,
                    effect: None,
                    elicitation: None,
                    carry: None,
                    outcome_unknown: None,
                };
                interrupt(RunState { requests: vec![request], ..state })
            }
        },
        Consulted::AfterModel { .. } => {
            let mut reset = state;
            let reply = std::mem::take(&mut reset.reply);
            match decision {
                Decision::Proceed => after_reply(reset, reply),
                Decision::Guide { feedback } => next_step(with_feedback(reset, feedback)),
                _ => finish(reset, StopReason::Denied, None, None),
            }
        }
        Consulted::BeforeTool { index, call } => {
            // A recovery asks the hook again: its answer changes no saved outcome, and what it
            // refuses of a begun call may have run (ADR 0008, section 5).
            let entry = entry_of(&state, index).cloned();
            let saved = entry.as_ref().is_some_and(|entry| entry.outcome.is_some());
            let mut next = state;
            match decision {
                decision if saved || decision == Decision::Proceed => next.cleared.push(index),
                Decision::Interrupt { reason } => next.requests.push(ApprovalRequest {
                    request_id,
                    reason,
                    call: Some(call),
                    effect,
                    elicitation: None,
                    carry: None,
                    outcome_unknown: entry.map(|entry| OutcomeUnknown { key: entry.key }),
                }),
                Decision::Deny { reason: text } | Decision::Guide { feedback: text }
                    if entry.is_some() =>
                {
                    let result = error_result(&call, ToolErrorCode::ToolOutcomeUnknown, text);
                    next = with_result(next, index, result);
                }
                decision => next = with_result(next, index, decided_result(&call, &decision)),
            }
            gate(next, None, None)
        }
        Consulted::AfterTool { index, call, result, end } => {
            let proceed = decision == Decision::Proceed;
            let result = if proceed { result } else { decided_result(&call, &decision) };
            let next = kept(state, index, end.filter(|_| proceed));
            flush_results(with_result(next, index, result))
        }
    }
}

fn with_feedback(state: RunState, feedback: String) -> RunState {
    let content = vec![UserPart::Text { text: feedback }];
    with_message(state, Message::User { content })
}

fn with_message(mut state: RunState, message: Message) -> RunState {
    state.message_bytes += message_length(&message, media_tokens(&state.setup.budget));
    state.messages.to_mut().push(message);
    state
}

/// A denial becomes a denied result; guidance becomes the result's value.
fn decided_result(call: &ToolCall, decision: &Decision) -> ToolResult {
    match decision {
        Decision::Guide { feedback } => ToolResult {
            call_id: call.call_id.clone(),
            name: call.name.clone(),
            kind: ToolResultKind::Value,
            output: Value::String(feedback.clone()),
            content: None,
        },
        Decision::Deny { reason } => denied(call, reason.clone()),
        _ => denied(call, String::new()),
    }
}

fn denied(call: &ToolCall, message: String) -> ToolResult {
    ToolResult {
        call_id: call.call_id.clone(),
        name: call.name.clone(),
        kind: ToolResultKind::Denied,
        output: json!({ "code": "denied", "message": message }),
        content: None,
    }
}

fn with_result(mut state: RunState, index: usize, result: ToolResult) -> RunState {
    if let Some(slot) = state.results.get_mut(index) {
        *slot = Some(result);
    }
    state
}

/// Settles unknown names, tools the step did not offer and invalid JSON at once. The other tool
/// calls go to `before_tool` when a middleware implements it, else straight to the shell.
fn start_tools(state: RunState, batch: Vec<ToolCall>) -> Transition {
    let mut cleared = Vec::new();
    let results = batch
        .iter()
        .enumerate()
        .map(|(index, call)| {
            if !state.setup.tools.iter().any(|tool| tool.name == call.name) {
                let message = format!("Unknown tool: {}", call.name);
                return Some(error_result(call, ToolErrorCode::UnknownTool, message));
            }
            if state.offered.as_ref().is_some_and(|offered| !offered.contains(&call.name)) {
                let message = format!("Tool not offered at this step: {}", call.name);
                return Some(error_result(call, ToolErrorCode::ToolNotOffered, message));
            }
            if serde_json::from_str::<Value>(&call.input).is_err() {
                let message = "Invalid input: not valid JSON".to_owned();
                return Some(error_result(call, ToolErrorCode::InputInvalid, message));
            }
            cleared.push(index);
            None
        })
        .collect();
    let calls: Vec<Command> =
        batch.iter().map(|call| emit(AgentEvent::ToolCall { call: call.clone() })).collect();
    let step = state.step;
    let consults = state.setup.hooks.contains(&HookName::BeforeTool);
    let next = RunState {
        status: Status::Deciding,
        batch,
        results,
        emitted: 0,
        cleared: if consults { Vec::new() } else { cleared.clone() },
        ..state
    };
    if !consults {
        return after(calls, gate(next, None, None));
    }
    let asks: Vec<Command> = cleared
        .iter()
        .map(|&index| {
            Command::Consult(Consult {
                step,
                hook: Consulted::BeforeTool { index, call: next.batch[index].clone() },
            })
        })
        .collect();
    let mut flushed = after(calls, flush_results(next));
    flushed.commands.extend(asks);
    flushed
}

/// Once no `before_tool` decision is outstanding, sends the cleared tool calls to the shell, but
/// settles those whose outcome the journal holds. On a resume, `answers` holds the elicitation
/// answers and carries and `attempts` the approved asks and unknown outcomes, and every cleared
/// call is approved.
fn gate(
    state: RunState,
    answers: Option<&BTreeMap<String, Asked>>,
    attempts: Option<&BTreeMap<String, String>>,
) -> Transition {
    let undecided =
        (0..state.results.len()).any(|at| open(&state, at) && !state.cleared.contains(&at));
    if state.status != Status::Deciding || undecided {
        return stay(state);
    }
    let mut calls = Vec::new();
    let mut journaled = Vec::new();
    for (index, call) in state.batch.iter().enumerate() {
        if !state.cleared.contains(&index) {
            continue;
        }
        let entry = entry_of(&state, index);
        if let Some(outcome) = entry.and_then(|entry| entry.outcome.clone()) {
            journaled.push((index, ToolOutcome::Settled(outcome)));
            continue;
        }
        let attempt = attempts.and_then(|attempts| attempts.get(&call.call_id));
        // A begun call may have run: only an approval not yet attempted runs it again.
        let unknown =
            entry.is_some_and(|entry| attempt.is_none() || entry.attempt.as_ref() == attempt);
        let asked = answers.and_then(|answers| answers.get(&call.call_id));
        calls.push(RunnableToolCall {
            approved: answers.is_some(),
            answer: asked.and_then(|asked| asked.answer.clone()),
            carry: asked.and_then(|asked| asked.carry.clone()),
            attempt: attempt.filter(|_| !unknown).cloned(),
            unknown,
            ..runnable(&state, index, call)
        });
    }
    let step = state.step;
    // The cleared indexes stay until the next batch or resume replaces them: `interrupt` reads
    // them to tell the requests raised while the tools run apart.
    let mut next = flush_results(RunState { status: Status::Tools, ..state });
    for (index, outcome) in journaled {
        let settled = settle_tool(next.state, index, outcome);
        next = after(next.commands, settled);
    }
    if !calls.is_empty() {
        next.commands.push(Command::RunTools { step, calls });
    }
    next
}

/// The idempotency key of a tool call of the current batch.
fn key_of(state: &RunState, index: usize) -> String {
    format!("{}:{}:{index}", state.run_id, state.step)
}

/// A tool call of the batch as the shell runs it.
fn runnable(state: &RunState, index: usize, call: &ToolCall) -> RunnableToolCall {
    RunnableToolCall {
        approved: false,
        answer: None,
        carry: None,
        index,
        key: key_of(state, index),
        attempt: None,
        begun: None,
        unknown: false,
        call_id: call.call_id.clone(),
        name: call.name.clone(),
        input: edited(state, call),
    }
}

/// What the journal held of a tool call of the current batch when this execution started.
fn entry_of(state: &RunState, index: usize) -> Option<&JournalEntry> {
    let key = key_of(state, index);
    state.journal.iter().find(|entry| entry.key == key)
}

/// Saves the begin of a checked `write` or `external` tool call, then has the shell execute it.
fn begin(state: RunState, call: RunnableToolCall) -> Transition {
    let entry =
        JournalEntry { key: call.key.clone(), attempt: call.attempt.clone(), outcome: None };
    let execute = Command::RunTools {
        step: state.step,
        calls: vec![RunnableToolCall { begun: Some(entry.clone()), ..call }],
    };
    saving(Save::Begin { entry }, Transition { state, commands: vec![execute] })
}

/// Settles a tool call, after charging its reported usage: a missing count is zero, its worst
/// case.
fn settle_tool(state: RunState, index: usize, outcome: ToolOutcome) -> Transition {
    let Some(usage) = outcome.usage().copied().filter(|_| state.status == Status::Tools) else {
        return settle(state, index, outcome);
    };
    let reported = PartialUsage {
        input_tokens: Some(usage.input_tokens.unwrap_or_default()),
        output_tokens: Some(usage.output_tokens.unwrap_or_default()),
        ..usage
    };
    let charged = charging(state, reported, &Usage::default());
    after(charged.commands, settle(charged.state, index, outcome))
}

/// Asks about a tool call, shown with the input it runs with.
fn ask(mut state: RunState, mut call: ToolCall, request: ApprovalRequest) -> Transition {
    if let Some(edited) = state.edits.get(&call.call_id) {
        call.input = exact_json_text(edited);
    }
    state.requests.push(ApprovalRequest { call: Some(call), ..request });
    flush_results(state)
}

fn settle(state: RunState, index: usize, outcome: ToolOutcome) -> Transition {
    let Some(call) = state.batch.get(index).cloned().filter(|_| state.status == Status::Tools)
    else {
        return stay(state);
    };
    let entry = entry_of(&state, index);
    let outcome_unknown = entry.map(|entry| OutcomeUnknown { key: entry.key.clone() });
    let result = match outcome {
        ToolOutcome::Approval { request_id, effect, elicitation, carry, .. } => {
            let asks = if elicitation.is_some() { "an answer" } else { "approval" };
            let request = ApprovalRequest {
                request_id,
                reason: format!("{} needs {asks}", call.name),
                call: None,
                effect: Some(effect),
                elicitation,
                carry,
                // A begin loaded from the journal may have run, whatever this attempt asks.
                outcome_unknown,
            };
            return ask(state, call, request);
        }
        ToolOutcome::Unknown { request_id, effect, idempotent, .. } => {
            // An idempotent tool runs again with the same key; any other call waits for a human.
            if idempotent {
                // The rerun belongs to the attempt that began.
                let attempt = entry.and_then(|entry| entry.attempt.clone());
                let again = RunnableToolCall { attempt, ..runnable(&state, index, &call) };
                return begin(state, again);
            }
            let request = ApprovalRequest {
                request_id,
                reason: format!("{} may have run: its outcome is unknown", call.name),
                call: None,
                effect: Some(effect),
                elicitation: None,
                carry: None,
                outcome_unknown,
            };
            return ask(state, call, request);
        }
        ToolOutcome::Settled(settled) => settled,
        ToolOutcome::Invalid { issues, .. } => {
            let message = format!("Invalid input: {}", issues.join("; "));
            let result = error_result(&call, ToolErrorCode::InputInvalid, message);
            return settled_result(state, index, call, result, None);
        }
    };
    let output = |value: Value| match state.edits.get(&call.call_id) {
        Some(edited) => json!({ "editedInput": edited, "output": value }),
        None => value,
    };
    let ends = Some(&call.name) == state.setup.end_on.as_ref();
    let (result, end) = match result {
        SettledOutcome::Returned { value, .. } => {
            // Only a value the end tool returned can end the run; `after_tool` still decides last.
            let end = ends.then(|| value.clone());
            let (call_id, name) = (call.call_id.clone(), call.name.clone());
            let kind = ToolResultKind::Value;
            (ToolResult { call_id, name, kind, output: output(value), content: None }, end)
        }
        // The end tool's value is the run's output, which is JSON: tool content cannot be one.
        SettledOutcome::Attached { .. } if ends => {
            let message = "the end tool cannot return tool content: the run output is JSON";
            (error_result(&call, ToolErrorCode::ToolFailed, message.to_owned()), None)
        }
        SettledOutcome::Attached { value, content, .. } => {
            let (call_id, name) = (call.call_id.clone(), call.name.clone());
            let kind = ToolResultKind::Content;
            let content = Some(content);
            (ToolResult { call_id, name, kind, output: output(value), content }, None)
        }
        SettledOutcome::Coded { code, message, .. } => (error_result(&call, code, message), None),
        SettledOutcome::Threw { error, .. } => {
            let message = format!("{}: {}", error.name, error.message);
            (error_result(&call, ToolErrorCode::ToolFailed, message), None)
        }
    };
    settled_result(state, index, call, result, end)
}

/// Records a settled result, unless `after_tool` decides on it first.
fn settled_result(
    state: RunState,
    index: usize,
    call: ToolCall,
    result: ToolResult,
    end: Option<Value>,
) -> Transition {
    if !state.setup.hooks.contains(&HookName::AfterTool) {
        return flush_results(with_result(kept(state, index, end), index, result));
    }
    let consult =
        Consult { step: state.step, hook: Consulted::AfterTool { index, call, result, end } };
    Transition { state, commands: vec![Command::Consult(consult)] }
}

/// Records an end value, unless a later call of the batch, in reply order, already did.
fn kept(mut state: RunState, index: usize, end: Option<Value>) -> RunState {
    let later = state.end_output.as_ref().and_then(|kept| kept.index).is_some_and(|at| at > index);
    if let (Some(value), false) = (end, later) {
        state.end_output = Some(EndValue { value, index: Some(index) });
    }
    state
}

/// Emits settled results in call order; once the batch is complete, sends them to the model.
fn flush_results(mut state: RunState) -> Transition {
    let mut commands = Vec::new();
    while let Some(Some(result)) = state.results.get(state.emitted) {
        commands.push(emit(AgentEvent::ToolResult { result: result.clone() }));
        state.emitted += 1;
    }
    if (0..state.results.len()).any(|at| open(&state, at)) {
        return Transition { state, commands };
    }
    let content = state.results.iter().flatten().cloned().map(ToolPart::ToolResult).collect();
    let next = if !state.requests.is_empty() {
        interrupt(state)
    } else if let Some(EndValue { value, .. }) = state.end_output.clone() {
        let answered = with_message(state, Message::Tool { content });
        end(answered, value.clone(), value)
    } else {
        let answered = with_message(state, Message::Tool { content });
        // A recorded end value ends the run once the batch is flushed, before any step limit.
        next_step(RunState {
            batch: Vec::new(),
            results: Vec::new(),
            emitted: 0,
            edits: BTreeMap::new(),
            ..answered
        })
    };
    after(commands, next)
}

/// A tool call is open while it has no result and waits for no approval.
fn open(state: &RunState, index: usize) -> bool {
    let call_id = state.batch.get(index).map(|call| &call.call_id);
    matches!(state.results.get(index), Some(None))
        && !state
            .requests
            .iter()
            .any(|request| request.call.as_ref().map(|call| &call.call_id) == call_id)
}

/// Saves the interrupt state, then emits one `interrupt` per approval request with it. The
/// requests `before_tool` raised come first, in call order; those raised while the tools ran
/// follow in call order, with the ids drawn for them in draw order, whatever the settle order
/// (ADR 0020 §2).
fn interrupt(mut state: RunState) -> Transition {
    let ran = |request: &ApprovalRequest| {
        let call_id = request.call.as_ref().map(|call| &call.call_id);
        let index = state.batch.iter().position(|call| Some(&call.call_id) == call_id);
        index.filter(|index| state.cleared.contains(index))
    };
    // Settled calls reach the core in the order their ids were drawn: the shell draws an id in
    // the poll that settles the call, and feeds the settled calls in the order they settled.
    let (drawn, mut requests): (Vec<_>, Vec<_>) =
        std::mem::take(&mut state.requests).into_iter().partition(|request| ran(request).is_some());
    let mut ordered = drawn.clone();
    ordered.sort_by_key(ran);
    // A sort keeps the length: every request gets a drawn id, none is dropped by the zip.
    debug_assert_eq!(ordered.len(), drawn.len(), "lugos defect: a request without a drawn id");
    for (request, first) in ordered.iter_mut().zip(&drawn) {
        request.request_id.clone_from(&first.request_id);
    }
    requests.extend(ordered);
    state.requests = requests;
    let saved = serialize_run_state(&state, None);
    let mut events: Vec<AgentEvent> = state
        .requests
        .iter()
        .map(|request| AgentEvent::Interrupt {
            request: request.clone(),
            state: Box::new(saved.clone()),
        })
        .collect();
    events.push(AgentEvent::RunFinished { stop_reason: StopReason::Interrupted, output: None });
    saving(Save::Interrupt { state: saved }, ended(state, events))
}

/// The input a cleared tool call runs with: the approver's edit, else the model's.
fn edited(state: &RunState, call: &ToolCall) -> Value {
    state
        .edits
        .get(&call.call_id)
        .cloned()
        .unwrap_or_else(|| serde_json::from_str(&call.input).unwrap_or_default())
}

fn error_result(call: &ToolCall, code: ToolErrorCode, message: String) -> ToolResult {
    ToolResult {
        call_id: call.call_id.clone(),
        name: call.name.clone(),
        kind: ToolResultKind::Error,
        output: json!({ "code": code, "message": message }),
        content: None,
    }
}

/// Places the loaded exchanges after the system message and before the run's input: a user
/// message holding a text input as one text part and parts as they are, then an assistant message holding a string output as is, any other as its JSON text.
fn with_history(mut state: RunState, exchanges: &[ConversationExchange]) -> RunState {
    let history: Vec<Message> = exchanges
        .iter()
        .flat_map(|exchange| {
            let answer =
                exchange.output.as_str().map_or_else(|| json_text(&exchange.output), str::to_owned);
            [
                Message::User { content: exchange.input.parts() },
                Message::Assistant { content: vec![AssistantPart::Text { text: answer }] },
            ]
        })
        .collect();
    let media = media_tokens(&state.setup.budget);
    state.message_bytes += history.iter().map(|m| message_length(m, media)).sum::<u64>();
    let at = state.messages.len().saturating_sub(1);
    state.messages.to_mut().splice(at..at, history);
    state
}

/// Ends with `end`, after appending the exchange when the run belongs to a conversation.
fn end(state: RunState, output: Value, stored: Value) -> Transition {
    let Some(conversation) = state.conversation.clone() else {
        return finish(state, StopReason::End, Some(output), Some(stored));
    };
    let exchange = ConversationExchange {
        run_id: state.run_id.clone(),
        input: conversation.input,
        output: stored,
    };
    let append = Command::AppendConversation { id: conversation.id, exchange, output };
    Transition { state, commands: vec![append] }
}

/// Saves the end, with the output as JSON data (`parsed`), then emits `run.finished`.
fn finish(
    state: RunState,
    stop_reason: StopReason,
    output: Option<Value>,
    parsed: Option<Value>,
) -> Transition {
    let event = AgentEvent::RunFinished { stop_reason, output };
    let end = RunEnd::Stopped { stop_reason, output: parsed };
    let state_saved = serialize_run_state(&state, None);
    saving(Save::End { state: state_saved, end }, ended(state, vec![event]))
}

/// Ends the run with `run.error`; a model call still in progress is charged first, unless its
/// request was never sent.
fn fail(state: RunState, error: SerializableError, sent: bool) -> Transition {
    let charged = if state.status == Status::Model && sent { charge(state) } else { stay(state) };
    let end = Save::End {
        state: serialize_run_state(&charged.state, None),
        end: RunEnd::Failed { error: error.clone() },
    };
    let failed = ended(charged.state, vec![AgentEvent::RunError { error }]);
    after(charged.commands, saving(end, failed))
}
