// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The id generator port.

/// Draws the ids of a run (run, messages, tool calls); ids are not secrets.
pub trait IdGen: Send + Sync {
    /// Returns the next id.
    fn next_id(&self) -> String;
}
