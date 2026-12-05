// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The errors lugos returns, and the plain form an error takes in an event.

use serde::{Deserialize, Serialize};
use std::error::Error;
use std::fmt;

/// The stable code of a [`LugosError`], safe to branch on; it serializes to the reference's string.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum ErrorCode {
    /// A configuration or programming mistake: the reference's `LugosConfigError`.
    ConfigInvalid,
    /// The conversation store failed.
    ConversationFailed,
    /// An embedding model returned another number of embeddings than values.
    EmbeddingInvalid,
    /// A durable run lost its lease.
    LeaseLost,
    /// A model reply ended without completing.
    ModelIncomplete,
    /// A structured answer failed its validation.
    OutputInvalid,
    /// A model returned provider data that is not JSON.
    ProviderDataInvalid,
    /// A prepared model request broke its rules.
    RequestInvalid,
    /// A run's events were consumed twice.
    RunConsumed,
    /// The run store failed.
    RunStoreFailed,
    /// A reply in tool-only answer mode called no tool.
    ToolCallMissing,
    /// A tool call named a tool the agent does not have.
    ToolUnknown,
}

impl ErrorCode {
    /// The reference's string for this code.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ConfigInvalid => "config_invalid",
            Self::ConversationFailed => "conversation_failed",
            Self::EmbeddingInvalid => "embedding_invalid",
            Self::LeaseLost => "lease_lost",
            Self::ModelIncomplete => "model_incomplete",
            Self::OutputInvalid => "output_invalid",
            Self::ProviderDataInvalid => "provider_data_invalid",
            Self::RequestInvalid => "request_invalid",
            Self::RunConsumed => "run_consumed",
            Self::RunStoreFailed => "run_store_failed",
            Self::ToolCallMissing => "tool_call_missing",
            Self::ToolUnknown => "tool_unknown",
        }
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// The error of every fallible lugos function: a stable [`ErrorCode`], a message, and the error
/// that caused it, if any.
#[derive(Debug)]
#[non_exhaustive]
pub struct LugosError {
    /// The stable code.
    pub code: ErrorCode,
    /// What went wrong, in lugos's words.
    pub message: String,
    /// The error that caused this one.
    pub source: Option<Box<dyn Error + Send + Sync>>,
}

impl LugosError {
    /// An error with `code` and `message`, and no source.
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into(), source: None }
    }

    /// A configuration or programming mistake: the code `config_invalid`.
    pub fn config(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::ConfigInvalid, message)
    }

    /// The same error, caused by `source`.
    #[must_use]
    pub fn with_source(mut self, source: impl Into<Box<dyn Error + Send + Sync>>) -> Self {
        self.source = Some(source.into());
        self
    }

    /// The reference's name of this error: `LugosConfigError` for `config_invalid`, else
    /// `LugosError`.
    #[must_use]
    pub fn name(&self) -> &'static str {
        if self.code == ErrorCode::ConfigInvalid { "LugosConfigError" } else { "LugosError" }
    }
}

impl fmt::Display for LugosError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl Error for LugosError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        self.source.as_deref().map(|source| source as &(dyn Error + 'static))
    }
}

/// An error as `run.error` carries it: plain, JSON-safe data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SerializableError {
    /// The error's name.
    pub name: String,
    /// The error's message.
    pub message: String,
    /// The error's code, when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl From<&LugosError> for SerializableError {
    fn from(error: &LugosError) -> Self {
        Self {
            name: error.name().to_owned(),
            message: error.message.clone(),
            code: Some(error.code.as_str().to_owned()),
        }
    }
}
