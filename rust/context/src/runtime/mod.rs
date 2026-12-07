// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The runtime layer: the hash, compaction and tool selection.

pub(crate) mod compaction;
pub(crate) mod hash;
pub(crate) mod redaction;
#[cfg(test)]
mod tests;
pub(crate) mod tool_selection;
