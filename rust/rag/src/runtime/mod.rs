// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The runtime layer: fingerprints, indexing, retrieval and the grounding guard.

pub(crate) mod fingerprint;
pub(crate) mod grounding;
pub(crate) mod indexing;
pub(crate) mod retriever;
#[cfg(test)]
mod tests;
pub(crate) mod tool;
