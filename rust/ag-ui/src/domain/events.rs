// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The AG-UI 1.0 events lugos emits, written by hand (ADR 0029, section 4): the protocol's JSON
//! form through serde, an absent field left out and never written `null`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The token counts of a run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    /// The tokens sent to models.
    pub input_tokens: u64,
    /// The tokens models wrote.
    pub output_tokens: u64,
}

/// Something a run needs from outside before it goes on.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AguiInterrupt {
    /// The lugos request id, which the client answers with.
    pub id: String,
    /// `tool_approval`, `approval`, `elicitation` or `outcome_unknown`.
    pub reason: String,
    /// The question, for a person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// The tool call it is about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    /// What an elicitation's answer must be.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_schema: Option<Map<String, Value>>,
    /// When the request expires, as the application recorded it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    /// The tool's effect, the form or the idempotency key, under `lugos`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Map<String, Value>>,
}

/// Why a run that did not fail ended.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
#[non_exhaustive]
pub enum RunFinishedOutcome {
    /// The run answered.
    Success,
    /// The run waits for answers.
    Interrupt {
        /// What it waits for.
        interrupts: Vec<AguiInterrupt>,
    },
    /// The run stopped before its answer; `metadata.lugos.stopReason` says why.
    Cancelled,
}

/// An AG-UI event lugos emits. Every variant has the protocol's JSON form, tagged by `type`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "SCREAMING_SNAKE_CASE", rename_all_fields = "camelCase")]
#[non_exhaustive]
pub enum AguiEvent {
    /// `RUN_STARTED`: the run opens, under the client's ids.
    RunStarted {
        /// The client's thread id.
        thread_id: String,
        /// The client's run id.
        run_id: String,
        /// The protocol's version.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        protocol_version: Option<String>,
        /// The lugos run id, under `lugos`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        metadata: Option<Map<String, Value>>,
    },
    /// `RUN_FINISHED`: the run ended without failing.
    RunFinished {
        /// The client's thread id.
        thread_id: String,
        /// The client's run id.
        run_id: String,
        /// Why it ended.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        outcome: Option<RunFinishedOutcome>,
        /// The run's output, never `null`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        result: Option<Value>,
        /// The run's tokens, when all of them are known.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<Vec<TokenUsage>>,
        /// The stop reason, under `lugos`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        metadata: Option<Map<String, Value>>,
    },
    /// `RUN_ERROR`: the run failed.
    RunError {
        /// A fixed text for a person, never the error's own.
        message: String,
        /// The error's code.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
        /// The run's tokens, when all of them are known.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<Vec<TokenUsage>>,
    },
    /// `STEP_STARTED`: a step began.
    StepStarted {
        /// `step-<n>`.
        step_name: String,
    },
    /// `STEP_FINISHED`: the step ended.
    StepFinished {
        /// `step-<n>`.
        step_name: String,
    },
    /// `TEXT_MESSAGE_START`: a text message opens.
    TextMessageStart {
        /// The message's id.
        message_id: String,
        /// `assistant`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        role: Option<String>,
    },
    /// `TEXT_MESSAGE_CONTENT`: a piece of the open message's text.
    TextMessageContent {
        /// The message's id.
        message_id: String,
        /// The text.
        delta: String,
    },
    /// `TEXT_MESSAGE_END`: the message closes.
    TextMessageEnd {
        /// The message's id.
        message_id: String,
    },
    /// `TOOL_CALL_START`: a tool call opens.
    ToolCallStart {
        /// The tool call's id.
        tool_call_id: String,
        /// The tool's name.
        tool_call_name: String,
        /// The text message of the same reply.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent_message_id: Option<String>,
    },
    /// `TOOL_CALL_ARGS`: the tool call's input text.
    ToolCallArgs {
        /// The tool call's id.
        tool_call_id: String,
        /// The input's JSON text.
        delta: String,
    },
    /// `TOOL_CALL_END`: the tool call's input is complete.
    ToolCallEnd {
        /// The tool call's id.
        tool_call_id: String,
    },
    /// `TOOL_CALL_RESULT`: what the model receives for the tool call.
    ToolCallResult {
        /// `<tool call id>-result`.
        message_id: String,
        /// The tool call's id.
        tool_call_id: String,
        /// The result's JSON text.
        content: String,
        /// `tool`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        role: Option<String>,
    },
    /// `CUSTOM`: `lugos.usage` or `lugos.discarded`.
    Custom {
        /// The event's name.
        name: String,
        /// Its value.
        value: Value,
    },
    /// `ACTIVITY_SNAPSHOT`: a piece of interface the application attached to the run.
    ActivitySnapshot {
        /// The activity message it describes.
        message_id: String,
        /// The kind of activity.
        activity_type: String,
        /// Its payload.
        content: Map<String, Value>,
        /// Whether it replaces the activity's content.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replace: Option<bool>,
    },
}
