// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/acceptance/model-port-contract.test.ts
//!
//! FR-RES12: each combinator passes `model_port_contract`, with its ports built around
//! `fake_model(vec![scenario.reply])`. The Rust contract has no abort case (D-3), and the cache
//! filled by the first pass is written when that pass's model is flushed (D-34).

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{BoxError, ModelPort, ModelRequest};
use lugos_models::{
    CachedModelOptions, FallbackOptions, RateLimiter, Release, cached_model, fallback_model,
    rate_limited, routed_model,
};
use lugos_testing::{ContractCase, ModelPortScenario, fake_model, model_port_contract};
use serde_json::json;
use std::sync::Arc;
use support::{MemoryCache, part};

/// A limiter that always lets a model call start, with no release.
struct Open;

impl RateLimiter for Open {
    fn acquire<'a>(
        &'a self,
        _request: &'a ModelRequest,
    ) -> BoxFuture<'a, Result<Option<Release>, BoxError>> {
        futures::future::ready(Ok(None)).boxed()
    }
}

fn failures(combinator: &str, cases: &[ContractCase]) -> Vec<String> {
    cases
        .iter()
        .filter_map(|case| {
            block_on(case.run()).err().map(|error| format!("{combinator}: {}: {error}", case.name))
        })
        .collect()
}

/// FR-RES12: given fallbackModel whose first port fails with a retryable error part, routedModel,
/// cachedModel with an empty cache, cachedModel with a cache pre-filled by a first pass, and
/// rateLimited, each around fakeModel([scenario.reply]), when modelPortContract runs, then every
/// case passes for each of the five
#[test]
fn every_combinator_passes_the_contract() {
    // A first pass through cached_model fills the cache; the second serves every case from it,
    // over a port with no scripted turn, so that a miss fails.
    let prefilled = MemoryCache::new();
    let cache = prefilled.clone();
    let first = Arc::new(std::sync::Mutex::new(Vec::new()));
    let models = first.clone();
    for case in model_port_contract(move |scenario: &ModelPortScenario| {
        let model = cached_model(
            Arc::new(fake_model(vec![scenario.reply.clone()])),
            cache.clone(),
            CachedModelOptions::default(),
        );
        models.lock().expect("unpoisoned").push(model.clone());
        model
    }) {
        block_on(case.run()).ok();
    }
    for model in first.lock().expect("unpoisoned").iter() {
        block_on(model.flush());
    }
    assert!(!prefilled.writes().is_empty());

    let ports: Vec<(&str, Vec<ContractCase>)> = vec![
        (
            "fallbackModel",
            model_port_contract(|scenario: &ModelPortScenario| {
                let error = part(
                    json!({ "type": "error", "error": { "retryable": true }, "requestSent": true }),
                );
                let ports: Vec<Arc<dyn ModelPort>> = vec![
                    Arc::new(fake_model(vec![vec![error]]).with_id("primary:model")),
                    Arc::new(fake_model(vec![scenario.reply.clone()]).with_id("secondary:model")),
                ];
                fallback_model(ports, FallbackOptions::default()).expect("a valid fallback")
            }),
        ),
        (
            "routedModel",
            model_port_contract(|scenario: &ModelPortScenario| {
                let inner: Arc<dyn ModelPort> = Arc::new(fake_model(vec![scenario.reply.clone()]));
                routed_model(
                    move |_: &ModelRequest| Ok::<_, BoxError>(inner.clone()),
                    "router:default",
                )
            }),
        ),
        (
            "cachedModel, empty cache",
            model_port_contract(|scenario: &ModelPortScenario| {
                let port = Arc::new(fake_model(vec![scenario.reply.clone()]));
                cached_model(port, MemoryCache::new(), CachedModelOptions::default())
            }),
        ),
        (
            "cachedModel, pre-filled cache",
            model_port_contract(move |_: &ModelPortScenario| {
                cached_model(
                    Arc::new(fake_model(vec![])),
                    prefilled.clone(),
                    CachedModelOptions::default(),
                )
            }),
        ),
        (
            "rateLimited",
            model_port_contract(|scenario: &ModelPortScenario| {
                rate_limited(Arc::new(fake_model(vec![scenario.reply.clone()])), Arc::new(Open))
            }),
        ),
    ];
    let failed: Vec<String> =
        ports.iter().flat_map(|(combinator, cases)| failures(combinator, cases)).collect();
    assert_eq!(failed, Vec::<String>::new());
}
