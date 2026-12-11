// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The crate's coded error, whose codes the core's `ErrorCode` does not hold: the reference's
//! `LugosError` coded `mcp_unavailable` and its `LugosConfigError` (`config_invalid`).

use std::fmt;

/// Why `connect_mcp` failed: the server cannot be reached, does not speak MCP 2026-07-28 or
/// answered what lugos cannot read (`mcp_unavailable`), or the options are not usable
/// (`config_invalid`). Its text never holds a value of the caller's `headers`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpError {
    code: &'static str,
    message: String,
}

impl McpError {
    pub(crate) fn unavailable(message: String) -> Self {
        Self { code: "mcp_unavailable", message }
    }

    pub(crate) fn config(message: String) -> Self {
        Self { code: "config_invalid", message }
    }

    /// The reference's code: `mcp_unavailable` or `config_invalid`.
    #[must_use]
    pub fn code(&self) -> &'static str {
        self.code
    }

    /// The reference's name: `LugosConfigError` for `config_invalid`, else `LugosError`.
    #[must_use]
    pub fn name(&self) -> &'static str {
        if self.code == "config_invalid" { "LugosConfigError" } else { "LugosError" }
    }

    /// What went wrong, in the reference's words.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for McpError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for McpError {}
