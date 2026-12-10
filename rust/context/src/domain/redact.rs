// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Redaction (ADR 0016, section 9): the caller's function applied to the untrusted texts of a
//! model request, string leaf by string leaf. System messages, provider data and tool specs are
//! never touched.

use lugos_core::{AssistantPart, Message, ToolPart, UserPart, json_text};
use serde_json::Value;
use std::sync::Arc;

/// Where a text comes from: a user message, an assistant message, a tool call or a tool result.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RedactWhere {
    /// A user message's text.
    User,
    /// An assistant message's text.
    Assistant,
    /// A string leaf of a tool call's input, or the whole input when it is not JSON.
    ToolArguments,
    /// A string leaf of a tool result's output.
    ToolResult,
}

impl RedactWhere {
    /// The reference's name: `user`, `assistant`, `tool.arguments` or `tool.result`.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
            Self::ToolArguments => "tool.arguments",
            Self::ToolResult => "tool.result",
        }
    }
}

/// The caller's redaction: `text` with what must not leave the process replaced. Synchronous.
pub type Redact = Arc<dyn Fn(&str, RedactWhere) -> String + Send + Sync>;

/// Each string leaf of `value` redacted; object keys, numbers, booleans and null kept.
fn walk(value: &Value, redact: &dyn Fn(&str, RedactWhere) -> String, place: RedactWhere) -> Value {
    match value {
        Value::String(text) => Value::String(redact(text, place)),
        Value::Array(items) => items.iter().map(|item| walk(item, redact, place)).collect(),
        Value::Object(entries) => {
            entries.iter().map(|(key, item)| (key.clone(), walk(item, redact, place))).collect()
        }
        other => other.clone(),
    }
}

/// A tool call's input parsed, walked and written again (its object keys sorted, divergence
/// D-9); one text when it is not JSON.
fn arguments(input: &str, redact: &dyn Fn(&str, RedactWhere) -> String) -> String {
    match serde_json::from_str::<Value>(input) {
        Ok(value) => json_text(&walk(&value, redact, RedactWhere::ToolArguments)),
        Err(_) => redact(input, RedactWhere::ToolArguments),
    }
}

/// `messages` with each user, assistant, tool-call and tool-result text redacted, the text parts
/// of tool content as tool results; media parts are kept as they are.
#[must_use]
pub fn redact_messages(
    messages: &[Message],
    redact: &dyn Fn(&str, RedactWhere) -> String,
) -> Vec<Message> {
    // A media part cannot be scrubbed: it passes unchanged (ADR 0025 §7).
    let scrub = |part: &UserPart, place| match part {
        UserPart::Text { text } => UserPart::Text { text: redact(text, place) },
        other => other.clone(),
    };
    let user = |part: &UserPart| scrub(part, RedactWhere::User);
    let assistant = |part: &AssistantPart| match part {
        AssistantPart::Text { text } => {
            AssistantPart::Text { text: redact(text, RedactWhere::Assistant) }
        }
        AssistantPart::ToolCall(call) => {
            let mut call = call.clone();
            call.input = arguments(&call.input, redact);
            AssistantPart::ToolCall(call)
        }
        other => other.clone(),
    };
    let tool = |part: &ToolPart| match part {
        ToolPart::ToolResult(result) => {
            let mut result = result.clone();
            result.output = walk(&result.output, redact, RedactWhere::ToolResult);
            let parts = result.content.iter_mut().flatten();
            parts.for_each(|each| *each = scrub(each, RedactWhere::ToolResult));
            ToolPart::ToolResult(result)
        }
        other => other.clone(),
    };
    let message = |message: &Message| match message {
        Message::User { content } => Message::User { content: content.iter().map(user).collect() },
        Message::Assistant { content } => {
            Message::Assistant { content: content.iter().map(assistant).collect() }
        }
        Message::Tool { content } => Message::Tool { content: content.iter().map(tool).collect() },
        other => other.clone(),
    };
    messages.iter().map(message).collect()
}
