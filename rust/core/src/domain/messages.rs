// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The messages of a conversation with a model.

/// A part of a user message.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum UserPart {
    /// Text.
    Text {
        /// The text.
        text: String,
    },
}

/// A message sent to a model. Untrusted content travels only in user and tool messages.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum Message {
    /// The agent's instructions.
    System {
        /// The instructions.
        content: String,
    },
    /// The user's input.
    User {
        /// The parts of the input.
        content: Vec<UserPart>,
    },
}
