// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The futures and streams of lugos-models are `Send`, so that a multi-threaded executor can
//! drive them (ADR 0018, section 7). The assertions are generic bounds: a type that is not `Send`
//! does not compile.

mod support;

use futures::executor::block_on;
use lugos_core::{ModelPort, ModelRequest};
use lugos_models::{
    CachedModel, CachedModelOptions, CachedPromptSource, CachedPromptSourceOptions, FallbackModel,
    FallbackOptions, PromptRef, PromptSource, RateLimited, RoutedModel, cached_model,
    cached_prompt_source, fallback_model, rate_limited, routed_model,
};
use lugos_testing::{fake_model, fixed_clock};
use std::sync::Arc;
use support::{CountingSource, MemoryCache, prompt};

/// Compiles only for a `Send` value.
fn send<T: Send>(value: T) -> T {
    value
}

/// Compiles only for a `Send` and `Sync` type.
fn shared<T: Send + Sync>() {}

/// Every combinator's stream, flush() and refresh() futures and a cached source's get future
/// are Send, and each port is Send and Sync
#[test]
fn futures_and_streams_are_send() {
    shared::<CachedModel>();
    shared::<CachedPromptSource>();
    shared::<FallbackModel>();
    shared::<RateLimited>();
    shared::<RoutedModel>();
    let port = || -> Arc<dyn ModelPort> { Arc::new(fake_model(vec![])) };
    let cached = cached_model(port(), MemoryCache::new(), CachedModelOptions::default());
    drop(send(cached.stream(ModelRequest::default())));
    block_on(send(cached.flush()));
    let fallback = fallback_model(vec![port()], FallbackOptions::default()).expect("one port");
    drop(send(fallback.stream(ModelRequest::default())));
    let inner = port();
    let routed =
        routed_model(move |_: &ModelRequest| Ok::<_, lugos_core::BoxError>(inner.clone()), "r");
    drop(send(routed.stream(ModelRequest::default())));
    let limited = rate_limited(port(), Arc::new(support::LoggingLimiter { log: Arc::default() }));
    drop(send(limited.stream(ModelRequest::default())));
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let prompts = cached_prompt_source(
        source,
        CachedPromptSourceOptions::new(0, Arc::new(fixed_clock(0, 0))),
    );
    let reference = PromptRef::name("triage");
    assert!(block_on(send(prompts.get(&reference))).is_ok());
    block_on(send(prompts.refresh()));
}
