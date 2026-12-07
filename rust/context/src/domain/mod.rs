// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The pure layer: where compaction cuts, redaction, and the reference's JSON text.

pub(crate) mod cut;
pub(crate) mod json;
pub(crate) mod redact;
#[cfg(test)]
mod tests;
