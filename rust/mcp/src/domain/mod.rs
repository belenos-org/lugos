// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The pure rules: errors, tools, rounds, the JSON-RPC envelopes and the URL reader.

pub(crate) mod errors;
pub(crate) mod jsonrpc;
pub(crate) mod rounds;
pub(crate) mod tools;
pub(crate) mod url;

#[cfg(test)]
mod tests;
