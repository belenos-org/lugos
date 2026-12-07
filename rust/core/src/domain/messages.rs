// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The messages of a conversation with a model.

use super::json::required;
use super::tool_call::{ToolCall, ToolResult};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use std::ops::Deref;
use std::sync::Arc;

/// State a model returned for its next model call, from the adapter `source`; never read by lugos.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProviderData {
    /// The adapter that wrote it.
    pub source: String,
    /// The data.
    #[serde(deserialize_with = "required")]
    pub data: Value,
}

/// A part of a user message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
#[non_exhaustive]
pub enum UserPart {
    /// Text.
    Text {
        /// The text.
        text: String,
    },
}

/// A part of an assistant message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
#[non_exhaustive]
pub enum AssistantPart {
    /// Provider data, first in the message.
    ProviderData(ProviderData),
    /// Text.
    Text {
        /// The text.
        text: String,
    },
    /// A tool call.
    ToolCall(ToolCall),
}

/// A part of a tool message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
#[non_exhaustive]
pub enum ToolPart {
    /// A tool result.
    ToolResult(ToolResult),
}

/// A message sent to a model. Untrusted content travels only in user and tool messages.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "role", rename_all = "lowercase")]
#[non_exhaustive]
pub enum Message {
    /// Trusted instructions. Untrusted content never goes here.
    System {
        /// The instructions.
        content: String,
    },
    /// The user's input.
    User {
        /// The parts of the input.
        content: Vec<UserPart>,
    },
    /// A model's reply.
    Assistant {
        /// The parts of the reply.
        content: Vec<AssistantPart>,
    },
    /// The results of tool calls.
    Tool {
        /// The results.
        content: Vec<ToolPart>,
    },
}

/// The messages of a run, shared with each request and step context: a clone copies a pointer,
/// and the run appends in place unless a kept clone shares them, which it then copies once. Its
/// JSON form is the list of messages.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct History(Arc<Vec<Message>>);

impl History {
    /// The messages to change, copied first when another value shares them (a kept request or
    /// context keeps what it held).
    pub fn to_mut(&mut self) -> &mut Vec<Message> {
        Arc::make_mut(&mut self.0)
    }
}

impl Deref for History {
    type Target = [Message];

    fn deref(&self) -> &[Message] {
        &self.0
    }
}

impl From<Vec<Message>> for History {
    fn from(messages: Vec<Message>) -> Self {
        Self(Arc::new(messages))
    }
}

impl Serialize for History {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for History {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Vec::deserialize(deserializer).map(Self::from)
    }
}
