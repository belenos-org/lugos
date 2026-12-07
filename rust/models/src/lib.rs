// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Model combinators over any [`ModelPort`](lugos_core::ModelPort) (ADR 0015, section 7; ADR
//! 0021, section 4): fall back to another model, route each model call to the model the caller
//! chooses, replay cached replies, or wait for a rate limiter; and a prompt source cache.
//!
//! No timer and no executor: a cached model's writes and a cached prompt source's revalidations
//! are queued, and run when the caller drives [`CachedModel::flush`] and
//! [`CachedPromptSource::refresh`]. A model call is aborted by dropping its stream.
#![doc = include_str!("../README.md")]
#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod domain;
mod runtime;

pub use domain::errors::{CacheEntryInvalid, PromptNotFound};
pub use runtime::cached_model::{CachedModel, CachedModelOptions, KeyFn, ModelCache, cached_model};
pub use runtime::cached_prompt_source::{
    CachedPromptSource, CachedPromptSourceOptions, PromptFallbackFn, cached_prompt_source,
};
pub use runtime::fallback_model::{
    FallbackModel, FallbackOptions, OnFallBackFn, ShouldFallBackFn, fallback_model,
};
pub use runtime::prompt_source::{Prompt, PromptRef, PromptSource};
pub use runtime::rate_limited::{RateLimited, RateLimiter, Release, rate_limited};
pub use runtime::report::ErrorFn;
pub use runtime::routed_model::{ChooseFn, RoutedModel, routed_model};
