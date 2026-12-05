// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The pure layer: chunking, fingerprint text, filtering and grounding.

pub(crate) mod chunker;
pub(crate) mod document;
pub(crate) mod filter;
pub(crate) mod grounding;
pub(crate) mod json;
#[cfg(test)]
mod tests;
