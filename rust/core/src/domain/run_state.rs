// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The state of a run: the state machine's, and its serialized form, from which it resumes.

use super::budget::{Budget, media_tokens};
use super::decision::{ApprovalRequest, HookName};
use super::journal::JournalEntry;
use super::json::required;
use super::messages::{AssistantPart, History, Message, ProviderData, RunInput};
use super::model_call::{FinishReason, ResponseFormat, ToolChoice, ToolSpec, message_length};
use super::tool_call::{ToolCall, ToolResult};
use super::transition::Command;
use super::usage::{ReportedUsage, Usage};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// One finished run of a conversation: its input, a text or parts, and its decided output.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationExchange {
    /// The run's id.
    pub run_id: String,
    /// The run's input.
    pub input: RunInput,
    /// The run's output.
    #[serde(deserialize_with = "required")]
    pub output: Value,
}

/// The save points that write a checkpoint: a new run's first state, before a model call, a reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckpointPoint {
    /// A new run's first state.
    Created,
    /// Before a model call.
    Model,
    /// After a reply.
    Reply,
}

/// The end tool's value recorded before an interrupt; `value` may be JSON `null`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EndOutput {
    /// The value.
    #[serde(deserialize_with = "required")]
    pub value: Value,
}

/// The conversation a run belongs to, and its input.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunConversation {
    /// The conversation's id.
    pub id: String,
    /// The run's input.
    pub input: RunInput,
}

/// The save point a checkpoint was written at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    /// The save point.
    pub point: CheckpointPoint,
}

/// The versioned, JSON-safe projection of a run, from which it resumes; `version` is 1.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedRunState {
    /// The form's version: 1.
    pub version: u64,
    /// The run's id.
    pub run_id: String,
    /// The agent's name.
    pub agent: String,
    /// The conversation so far.
    pub messages: Vec<Message>,
    /// The current step.
    pub step: u64,
    /// The usage so far.
    pub usage: Usage,
    /// The tool calls of the batch not yet settled.
    pub pending_tool_calls: Vec<ToolCall>,
    /// The results of the batch already settled.
    pub tool_results: Vec<ToolResult>,
    /// The requests the run waits for.
    pub approvals: Vec<ApprovalRequest>,
    /// The end tool's value recorded before the interrupt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_output: Option<EndOutput>,
    /// The conversation the run belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<RunConversation>,
    /// The save point of a checkpoint; an interrupt state has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved: Option<Saved>,
}

/// Where the state machine stands; `Deciding` waits for a hook, the `prepare_model` pipeline, the
/// conversation store or the `before_tool` decisions of a batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    /// Not started.
    Ready,
    /// Waiting for a decision.
    Deciding,
    /// A model call is in progress.
    Model,
    /// Tool calls are in progress.
    Tools,
    /// The run has ended: later inputs change nothing.
    Finished,
}

/// When text reaches `text.delta`: as it arrives, once `after_model` proceeds, or never.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum StreamText {
    /// As it arrives.
    #[default]
    Live,
    /// Once the reply is kept.
    Held,
    /// Never.
    None,
}

/// The model reply being streamed in the current step; `finish_reason` comes with its `finish`
/// part.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Reply {
    /// The id of the model call's parts, kept so that held text is emitted with it.
    pub message_id: Option<String>,
    /// Provider data in arrival order, first in the assistant message.
    pub provider_data: Vec<ProviderData>,
    /// The text so far.
    pub text: String,
    /// The tool calls so far.
    pub tool_calls: Vec<ToolCall>,
    /// The usage the provider reported.
    pub usage: Option<ReportedUsage>,
    /// Why the stream finished.
    pub finish_reason: Option<FinishReason>,
}

/// The end tool's last kept value in the batch, with its batch index (reply order wins).
#[derive(Debug, Clone, PartialEq)]
pub struct EndValue {
    /// The value.
    pub value: Value,
    /// Its tool call's index in the batch; `None` when no settled call of a restored batch
    /// holds it.
    pub index: Option<usize>,
}

/// The agent's setup a state starts or is restored under. Start from [`Setup::new`].
#[derive(Debug, Clone, PartialEq)]
pub struct Setup {
    /// The run's limits.
    pub budget: Budget,
    /// The agent's tools, as the model sees them.
    pub tools: Vec<ToolSpec>,
    /// The hooks that at least one middleware implements.
    pub hooks: Vec<HookName>,
    /// Whether a middleware implements `prepare_model`.
    pub prepares: bool,
    /// `Json` when the agent declares an output schema.
    pub format: ResponseFormat,
    /// Whether and which tools the model may call.
    pub tool_choice: ToolChoice,
    /// The end tool's name; with it, the run is in tool-only answer mode.
    pub end_on: Option<String>,
    /// When text reaches `text.delta`.
    pub stream_text: StreamText,
    /// Whether a store writes the save points; without one, a checkpoint carries no history,
    /// which a long run would otherwise copy at each step.
    pub durable: bool,
}

impl Setup {
    /// A setup with `budget` and every other field at its default: no tool, no hook.
    #[must_use]
    pub fn new(budget: Budget) -> Self {
        Self {
            budget,
            tools: Vec::new(),
            hooks: Vec::new(),
            prepares: false,
            format: ResponseFormat::Text,
            tool_choice: ToolChoice::Auto,
            end_on: None,
            stream_text: StreamText::Live,
            durable: true,
        }
    }
}

/// The state of the pure loop state machine. Plain data, so that a run can be serialized.
#[derive(Debug, Clone, PartialEq)]
pub struct RunState {
    /// Where the machine stands.
    pub status: Status,
    /// The run's id.
    pub run_id: String,
    /// The agent's name.
    pub agent: String,
    /// When the run started, in milliseconds.
    pub started_at: u64,
    /// The transcript.
    pub messages: History,
    /// The sum of the `message_length` of `messages`, so that a step's work stays constant.
    pub message_bytes: u64,
    /// The current step.
    pub step: u64,
    /// The usage charged so far.
    pub usage: Usage,
    /// The reply being streamed.
    pub reply: Reply,
    /// The agent's setup.
    pub setup: Setup,
    /// The usage charged for the current model call when the provider reports none.
    pub worst_case: Usage,
    /// The tool names the step's prepared request offered; every tool when `None`. Not serialized.
    pub offered: Option<Vec<String>>,
    /// The end tool's last kept value in the batch.
    pub end_output: Option<EndValue>,
    /// The conversation the run belongs to, and its input, appended when it ends.
    pub conversation: Option<RunConversation>,
    /// The current batch, in call order.
    pub batch: Vec<ToolCall>,
    /// The batch's results; a result stays `None` until its tool call settles.
    pub results: Vec<Option<ToolResult>>,
    /// How many leading results of the batch were emitted as `tool.result`.
    pub emitted: usize,
    /// Batch indexes cleared by `before_tool`, run once every decision of the batch is in.
    pub cleared: Vec<usize>,
    /// The approval requests the run waits for; it is interrupted once no tool call is open.
    pub requests: Vec<ApprovalRequest>,
    /// The inputs approvers edited, by call id, for the current batch.
    pub edits: BTreeMap<String, Value>,
    /// The commands held until the save in flight is applied, in order.
    pub after: Vec<Command>,
    /// The journal a durable run started with, by idempotency key.
    pub journal: Vec<JournalEntry>,
}

/// The state before `start`: the agent's name, the run's first messages and its setup.
#[must_use]
pub fn initial_run_state(agent: &str, messages: Vec<Message>, setup: Setup) -> RunState {
    RunState {
        status: Status::Ready,
        run_id: String::new(),
        agent: agent.to_owned(),
        started_at: 0,
        message_bytes: messages
            .iter()
            .map(|m| message_length(m, media_tokens(&setup.budget)))
            .sum(),
        messages: messages.into(),
        step: 0,
        usage: Usage::default(),
        reply: Reply::default(),
        setup,
        worst_case: Usage::default(),
        offered: None,
        end_output: None,
        conversation: None,
        batch: Vec::new(),
        results: Vec::new(),
        emitted: 0,
        cleared: Vec::new(),
        requests: Vec::new(),
        edits: BTreeMap::new(),
        after: Vec::new(),
        journal: Vec::new(),
    }
}

/// The state a run resumes from: its projection without the agent's setup; `point` marks a
/// checkpoint.
#[must_use]
pub fn serialize_run_state(state: &RunState, point: Option<CheckpointPoint>) -> SerializedRunState {
    serialized(state, point, state.messages.to_vec())
}

/// [`serialize_run_state`] with these messages.
pub(crate) fn serialized(
    state: &RunState,
    point: Option<CheckpointPoint>,
    messages: Vec<Message>,
) -> SerializedRunState {
    SerializedRunState {
        version: 1,
        run_id: state.run_id.clone(),
        agent: state.agent.clone(),
        messages,
        step: state.step,
        usage: state.usage,
        pending_tool_calls: state
            .requests
            .iter()
            .filter_map(|request| request.call.clone())
            .collect(),
        tool_results: state.results.iter().flatten().cloned().collect(),
        approvals: state.requests.clone(),
        end_output: state.end_output.as_ref().map(|end| EndOutput { value: end.value.clone() }),
        conversation: state.conversation.clone(),
        saved: point.map(|point| Saved { point }),
    }
}

/// Restores a serialized state under the agent's setup. A pending batch is the tool calls of the
/// last assistant message; the results before the first unsettled one were already emitted.
#[must_use]
pub fn restore_run_state(agent: &str, saved: &SerializedRunState, setup: Setup) -> RunState {
    let batch: Vec<ToolCall> = match saved.messages.last() {
        Some(Message::Assistant { content }) if !saved.pending_tool_calls.is_empty() => content
            .iter()
            .filter_map(|part| match part {
                AssistantPart::ToolCall(call) => Some(call.clone()),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    };
    let results: Vec<Option<ToolResult>> = batch
        .iter()
        .map(|call| {
            saved.tool_results.iter().find(|result| result.call_id == call.call_id).cloned()
        })
        .collect();
    let emitted = results.iter().position(Option::is_none).unwrap_or(results.len());
    // The recorded end value came from the last end tool call that settled with that value: a
    // later one with another value was guided. A resume settles no edited call before it.
    let end_output = saved.end_output.as_ref().map(|end| EndValue {
        value: end.value.clone(),
        index: batch.iter().zip(&results).rposition(|(call, result)| {
            Some(&call.name) == setup.end_on.as_ref()
                && result.as_ref().map(|result| &result.output) == Some(&end.value)
        }),
    });
    RunState {
        run_id: saved.run_id.clone(),
        step: saved.step,
        usage: saved.usage,
        batch,
        results,
        emitted,
        requests: saved.approvals.clone(),
        end_output,
        conversation: saved.conversation.clone(),
        ..initial_run_state(agent, saved.messages.clone(), setup)
    }
}
