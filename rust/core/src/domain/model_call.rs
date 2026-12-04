// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! What one model call sends and what its stream yields.

use super::messages::Message;
use super::usage::ReportedUsage;
use serde::{Deserialize, Serialize};

/// Why a model stream finished, unified across providers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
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

/// One part of a model stream. A completed stream ends with exactly one `finish`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type")]
#[non_exhaustive]
pub enum ModelStreamPart {
    /// `text-delta`: a piece of the reply's text.
    #[serde(rename = "text-delta")]
    TextDelta {
        /// The text.
        delta: String,
    },
    /// `finish`: the end of a completed stream, with the usage the provider reported, if any.
    #[serde(rename = "finish", rename_all = "camelCase")]
    Finish {
        /// Why the stream finished.
        finish_reason: FinishReason,
        /// The reported usage.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<ReportedUsage>,
    },
}

/// What one model call sends to a [`ModelPort`](crate::ModelPort).
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct ModelRequest {
    /// The conversation so far: the instructions first, then the user's input.
    pub messages: Vec<Message>,
}
