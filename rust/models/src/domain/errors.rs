// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The crate's coded errors, whose codes the core's `ErrorCode` does not hold: the reference's
//! `LugosError` coded `prompt_not_found` and `cache_entry_invalid`.

use std::fmt;

/// The error of a fetch whose name, version or label the source does not hold: the reference's
/// `LugosError` coded `prompt_not_found`. A cached prompt source never answers it with its
/// fallback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptNotFound {
    /// What was not found.
    pub message: String,
}

impl PromptNotFound {
    /// The reference's code, `prompt_not_found`.
    #[must_use]
    pub fn code(&self) -> &'static str {
        "prompt_not_found"
    }
}

impl fmt::Display for PromptNotFound {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code(), self.message)
    }
}

impl std::error::Error for PromptNotFound {}

/// A stored entry that is not a complete reply, reported to a cached model's `on_error`: the
/// reference's `LugosError` coded `cache_entry_invalid`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CacheEntryInvalid {
    /// The key the entry is stored under.
    pub key: String,
}

impl CacheEntryInvalid {
    /// The reference's code, `cache_entry_invalid`.
    #[must_use]
    pub fn code(&self) -> &'static str {
        "cache_entry_invalid"
    }
}

impl fmt::Display for CacheEntryInvalid {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let key = &self.key;
        write!(
            formatter,
            "{}: cachedModel: the entry under key {key} is not a complete reply",
            self.code()
        )
    }
}

impl std::error::Error for CacheEntryInvalid {}
