// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A caller key that varies by tenant for the same request (ADR 0015, section 7). The policy is
//! the caller's: `cached_model` calls the key function for each model call, so one request read
//! for two tenants reads two keys and stores two replies. Each write is driven by
//! `CachedModel::flush()` before the next read (D-34).

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{ModelRequest, ModelStreamPart};
use lugos_models::{CachedModelOptions, cached_model};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{Behaviour, Counting, MemoryCache, collect, lock, part, request};

/// FR-RES17: given a caller key that names the current tenant, when the same request streams for
/// acme, globex, acme, then globex, then the port is called after each 1, 2, 2 and 2 times, and
/// acme and globex each replay their own reply
#[test]
fn a_tenant_key_separates_one_request() {
    let answered = Arc::new(AtomicUsize::new(0));
    let count = answered.clone();
    let numbered: Behaviour = Arc::new(move |_| {
        let call = count.fetch_add(1, Ordering::SeqCst) + 1;
        let parts = vec![
            part(json!({ "type": "text-delta", "delta": format!("Reply {call}") })),
            part(json!({ "type": "finish", "finishReason": { "unified": "stop" } })),
        ];
        futures::stream::iter(parts).boxed()
    });
    let port = Counting::new("host:model", numbered);
    let cache = MemoryCache::new();
    let tenant = Arc::new(Mutex::new("acme"));
    let current = tenant.clone();
    let mut options = CachedModelOptions::default();
    options.key = Some(Arc::new(move |_: &ModelRequest| format!("{}/hello", lock(&current))));
    let model = cached_model(port.clone(), cache.clone(), options);

    let (mut calls, mut replies) = (Vec::new(), Vec::new());
    for name in ["acme", "globex", "acme", "globex"] {
        *lock(&tenant) = name;
        let parts = collect(&model, request("Hi"));
        block_on(model.flush());
        calls.push(port.calls());
        let text: String = parts
            .iter()
            .filter_map(|part| match part {
                ModelStreamPart::TextDelta { delta } => Some(delta.as_str()),
                _ => None,
            })
            .collect();
        replies.push(text);
    }

    assert_eq!(calls, [1, 2, 2, 2]);
    assert_eq!(replies, ["Reply 1", "Reply 2", "Reply 1", "Reply 2"]);
    assert_eq!(cache.reads(), ["acme/hello", "globex/hello", "acme/hello", "globex/hello"]);
}
