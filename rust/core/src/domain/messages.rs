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

/// A part of a user message or of tool content: text, an image or a file. Untrusted content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
#[non_exhaustive]
pub enum UserPart {
    /// Text.
    Text {
        /// The text.
        text: String,
    },
    /// An image.
    Image(#[serde(deserialize_with = "one_source")] ImagePart),
    /// A file.
    File(#[serde(deserialize_with = "one_source")] FilePart),
}

/// An image (`image/png`, `image/jpeg`, `image/gif` or `image/webp`), inline as padded base64
/// `data` or by an absolute `https:` `url` that the provider fetches; lugos never fetches it.
/// Exactly one of `data` and `url` is set: reading a part with both or neither is an error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePart {
    /// The media type.
    pub media_type: String,
    /// The bytes, as padded base64 without a `data:` prefix.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    /// The URL the provider fetches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// A PDF (`application/pdf`), inline or by URL as an [`ImagePart`] is, with an optional
/// `filename`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePart {
    /// The media type.
    pub media_type: String,
    /// The file's name, never empty.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    /// The bytes, as padded base64 without a `data:` prefix.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    /// The URL the provider fetches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// A media part's two sources, of which exactly one is set.
pub(crate) trait Sources {
    fn sources(&self) -> (&Option<String>, &Option<String>);
}

impl Sources for ImagePart {
    fn sources(&self) -> (&Option<String>, &Option<String>) {
        (&self.data, &self.url)
    }
}

impl Sources for FilePart {
    fn sources(&self) -> (&Option<String>, &Option<String>) {
        (&self.data, &self.url)
    }
}

/// Reads a media part, refusing one with both or neither of `data` and `url` (divergence D-2).
fn one_source<'de, D: Deserializer<'de>, P: Deserialize<'de> + Sources>(
    deserializer: D,
) -> Result<P, D::Error> {
    let part = P::deserialize(deserializer)?;
    match part.sources() {
        (Some(_), None) | (None, Some(_)) => Ok(part),
        (data, _) => Err(serde::de::Error::custom(format!(
            "a part holds exactly one of data and url, not {}",
            if data.is_some() { "both" } else { "neither" }
        ))),
    }
}

/// What a run starts from: a text, or the parts of its user message. Its JSON form is the string
/// or the list of parts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RunInput {
    /// A text: one text part.
    Text(String),
    /// The parts of the user message.
    Parts(Vec<UserPart>),
}

impl RunInput {
    /// The parts of the user message: a text is one text part.
    #[must_use]
    pub fn parts(&self) -> Vec<UserPart> {
        match self {
            Self::Text(text) => vec![UserPart::Text { text: text.clone() }],
            Self::Parts(parts) => parts.clone(),
        }
    }
}

impl From<&str> for RunInput {
    fn from(text: &str) -> Self {
        Self::Text(text.to_owned())
    }
}

impl From<String> for RunInput {
    fn from(text: String) -> Self {
        Self::Text(text)
    }
}

impl From<Vec<UserPart>> for RunInput {
    fn from(parts: Vec<UserPart>) -> Self {
        Self::Parts(parts)
    }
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
