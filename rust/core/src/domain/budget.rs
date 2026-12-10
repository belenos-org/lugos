// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The limits of a run.

use super::usage::Usage;

/// The limits of one run. Token limits are totals for the whole run, checked before each model
/// call against the counted usage. lugos computes no money: a cost cap is a `beforeModel` hook.
/// Start from [`Budget::new`] and assign the token limits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub struct Budget {
    /// The most steps (model calls) the run may take.
    pub max_steps: u64,
    /// The most input tokens of the whole run.
    pub max_input_tokens: Option<u64>,
    /// The most output tokens of the whole run.
    pub max_output_tokens: Option<u64>,
    /// What the input bound counts for each image or file part, [`MEDIA_TOKENS`] when `None`: an
    /// estimate, since an image can cost more and a long PDF much more.
    pub media_tokens: Option<u64>,
}

/// The input tokens a media part counts for when the budget sets no `media_tokens`.
pub const MEDIA_TOKENS: u64 = 2000;

impl Budget {
    /// A budget of `max_steps` steps and no token limit.
    #[must_use]
    pub fn new(max_steps: u64) -> Self {
        Self { max_steps, max_input_tokens: None, max_output_tokens: None, media_tokens: None }
    }
}

/// The output-token bound of a model call whose input bound is `input_bound`: the output tokens
/// left, `None` (no bound) without an output limit, and `Some(0)` when the input bound exceeds
/// the input tokens left. Below 1, the model call must not start.
pub(crate) fn output_allowance(budget: &Budget, used: &Usage, input_bound: u64) -> Option<u64> {
    if let Some(max) = budget.max_input_tokens {
        if used.input_tokens.saturating_add(input_bound) > max {
            return Some(0);
        }
    }
    budget.max_output_tokens.map(|max| max.saturating_sub(used.output_tokens))
}

/// What the input bound counts for each media part of a run under `budget`.
pub(crate) fn media_tokens(budget: &Budget) -> u64 {
    budget.media_tokens.unwrap_or(MEDIA_TOKENS)
}
