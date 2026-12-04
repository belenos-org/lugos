// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What one model call sends and what its stream yields.

use super::json::{JsonSchema, required};
use super::messages::{Message, ProviderData};
use super::tool_call::ToolCall;
use super::usage::ReportedUsage;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A tool as the model sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    /// The tool's name.
    pub name: String,
    /// What the tool does.
    pub description: String,
    /// The JSON Schema of its input.
    pub input_schema: JsonSchema,
}

/// A tool the model must call, as `ToolChoice::Tool` names it: `{ "type": "tool", "name" }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "NamedForm", into = "NamedForm")]
pub struct NamedTool {
    /// The tool's name.
    pub name: String,
}

/// The JSON form of [`NamedTool`], whose tag serde checks when reading.
#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum NamedForm {
    Tool { name: String },
}

impl From<NamedForm> for NamedTool {
    fn from(NamedForm::Tool { name }: NamedForm) -> Self {
        Self { name }
    }
}

impl From<NamedTool> for NamedForm {
    fn from(NamedTool { name }: NamedTool) -> Self {
        Self::Tool { name }
    }
}

/// Whether and which tools the model may call.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolChoice {
    /// The model decides.
    #[default]
    Auto,
    /// No tool.
    None,
    /// At least one tool.
    Required,
    /// This tool.
    #[serde(untagged)]
    Tool(NamedTool),
}

/// The form of the model's answer.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ResponseFormat {
    /// Text.
    #[default]
    Text,
    /// JSON that this schema validates.
    Json {
        /// The schema.
        schema: JsonSchema,
    },
}

/// What one model call sends to a [`ModelPort`](crate::ModelPort): start from
/// `ModelRequest::default()` and assign fields.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct ModelRequest {
    /// The conversation so far.
    pub messages: Vec<Message>,
    /// The tools the model may call.
    pub tools: Vec<ToolSpec>,
    /// Whether and which tools the model may call.
    pub tool_choice: ToolChoice,
    /// The form of the answer.
    pub response_format: ResponseFormat,
    /// The output-token limit of this model call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u64>,
    /// The sampling temperature.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    /// The sampling seed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<i64>,
}

/// Why a model stream finished, unified across providers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[non_exhaustive]
pub enum UnifiedFinishReason {
    /// The model ended its reply.
    Stop,
    /// The reply reached the output limit.
    Length,
    /// A content filter stopped the reply.
    ContentFilter,
    /// The model asked for tools.
    ToolCalls,
    /// The provider reported an error.
    Error,
    /// The stream was interrupted.
    Interrupted,
    /// Any other reason.
    Other,
}

/// Why a model stream finished, with the provider's own word.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinishReason {
    /// The reason, unified across providers.
    pub unified: UnifiedFinishReason,
    /// The provider's own word, when it gave one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<String>,
}

/// One part of a model stream. A completed stream ends with exactly one `finish` or `error`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
#[non_exhaustive]
pub enum ModelStreamPart {
    /// `provider-data`: state for the next model call.
    ProviderData(ProviderData),
    /// `text-delta`: a piece of the reply's text.
    TextDelta {
        /// The text.
        delta: String,
    },
    /// `tool-call`: a complete tool call.
    ToolCall(ToolCall),
    /// `finish`: the end of a completed stream, with the usage the provider reported, if any.
    Finish {
        /// Why the stream finished.
        finish_reason: FinishReason,
        /// The reported usage.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<ReportedUsage>,
    },
    /// `error`: the model call failed; `request_sent` tells whether it reached the provider.
    Error {
        /// The error, as the adapter gave it.
        #[serde(deserialize_with = "required")]
        error: Value,
        /// Whether the request was sent.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_sent: Option<bool>,
    },
}
