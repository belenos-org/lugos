// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The crate's coded error: the reference's `LugosError` coded `a2a_unavailable`, and its
//! `LugosConfigError` (`config_invalid`).

use std::fmt;

/// Why `connect_a2a` failed. No message holds a value the caller's `headers` returned.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum A2aError {
    /// The card cannot be read or is not usable: the code `a2a_unavailable`.
    Unavailable(String),
    /// Invalid options, a reserved header, a tool name or an endpoint lugos refuses: the code
    /// `config_invalid`.
    ConfigInvalid(String),
}

impl A2aError {
    /// The reference's code: `a2a_unavailable` or `config_invalid`.
    #[must_use]
    pub fn code(&self) -> &'static str {
        match self {
            Self::Unavailable(_) => "a2a_unavailable",
            Self::ConfigInvalid(_) => "config_invalid",
        }
    }

    /// The reference's name: `LugosConfigError` for `config_invalid`, else `LugosError`.
    #[must_use]
    pub fn name(&self) -> &'static str {
        match self {
            Self::Unavailable(_) => "LugosError",
            Self::ConfigInvalid(_) => "LugosConfigError",
        }
    }

    /// What went wrong, in the reference's words.
    #[must_use]
    pub fn message(&self) -> &str {
        match self {
            Self::Unavailable(message) | Self::ConfigInvalid(message) => message,
        }
    }
}

impl fmt::Display for A2aError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code(), self.message())
    }
}

impl std::error::Error for A2aError {}
