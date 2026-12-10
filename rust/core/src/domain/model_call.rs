// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What one model call sends and what its stream yields.

use super::budget::MEDIA_TOKENS;
use super::json::{JsonSchema, json_text, required};
use super::messages::{History, Message, ProviderData};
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
    pub messages: History,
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
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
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

/// The part of a model request that a `prepare_model` hook may rewrite.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct PreparedRequest {
    /// The messages sent.
    pub messages: History,
    /// The tools offered.
    pub tools: Vec<ToolSpec>,
}

/// The input-token bound of a model call, counting bytes and media parts: the UTF-8 byte length
/// of the request's JSON text, where each image or file part counts [`MEDIA_TOKENS`] instead of its
/// base64 `data`; a URL part's own bytes still count. Text stays bytes, conservative for
/// byte-level tokenizers; a media part's count is an estimate.
#[must_use]
pub fn request_byte_length(request: &ModelRequest) -> u64 {
    request_byte_length_with(request, MEDIA_TOKENS)
}

/// [`request_byte_length`], each media part counting `media_tokens`.
#[must_use]
pub fn request_byte_length_with(request: &ModelRequest, media_tokens: u64) -> u64 {
    let message_bytes = request.messages.iter().map(|m| message_length(m, media_tokens)).sum();
    request_bytes(request, message_bytes)
}

/// A message's share of the input bound: its JSON byte length with the `data` of each media part
/// left out, plus `media_tokens` for each media part of a user message or of tool content.
pub(crate) fn message_length(message: &Message, media_tokens: u64) -> u64 {
    let Ok(mut value) = serde_json::to_value(message) else { return 0 };
    let mut media = 0;
    let is_tool = matches!(message, Message::Tool { .. });
    let parts = value["content"].as_array_mut().into_iter().flatten();
    // A user message's parts, or each tool result's content.
    let parts = parts.flat_map(|part| match is_tool {
        true => {
            part.get_mut("content").and_then(Value::as_array_mut).into_iter().flatten().collect()
        }
        false => vec![part],
    });
    for part in parts.filter(|part| part["type"] == "image" || part["type"] == "file") {
        part.as_object_mut().map(|fields| fields.remove("data"));
        media += 1;
    }
    json_text(&value).len() as u64 + media * media_tokens
}

/// `request_byte_length(request)`, given the sum of the `message_length` of its messages: they
/// are not serialized again, so the work does not grow with the transcript.
pub(crate) fn request_bytes(request: &ModelRequest, message_bytes: u64) -> u64 {
    let rest = ModelRequest {
        messages: History::default(),
        tools: request.tools.clone(),
        tool_choice: request.tool_choice.clone(),
        response_format: request.response_format.clone(),
        max_output_tokens: request.max_output_tokens,
        temperature: request.temperature,
        seed: request.seed,
    };
    let separators = request.messages.len().saturating_sub(1) as u64;
    json_byte_length(&rest) + message_bytes + separators
}

/// The UTF-8 byte length of a value's JSON text, as the reference's `JSON.stringify` writes it.
pub(crate) fn json_byte_length<T: Serialize>(value: &T) -> u64 {
    serde_json::to_value(value).map_or(0, |value| json_text(&value).len() as u64)
}
