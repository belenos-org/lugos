// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/acceptance/cached-model-keys.test.ts
//!
//! FR-RES17 (M12; ADR 0015, section 7): the keys `cached_model` reads. The default key changes
//! with each field of a model request, and stays the same for the same request; a caller key is
//! called for each model call, so one request read for two tenants reads two keys. Each write is
//! driven by `CachedModel::flush()` before the next read (D-34).

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{ModelRequest, ModelStreamPart, NamedTool, ResponseFormat, ToolChoice, ToolSpec};
use lugos_models::{CachedModelOptions, cached_model};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use support::{Behaviour, Counting, MemoryCache, collect, lock, part, replying, request, stop};

/// given a full request and variants that each change exactly one of its fields, when each streams
/// through cachedModel with the default key, then each variant reads its own key, distinct from the
/// base’s, and the base repeated reads the same key
#[test]
fn each_field_changes_the_key() {
    let cache = MemoryCache::new();
    let port = Counting::new("host:model", replying(vec![stop(5, 3)]));
    let model = cached_model(port, cache.clone(), CachedModelOptions::default());
    let tool = ToolSpec {
        name: "lookup".to_owned(),
        description: "Look up an order.".to_owned(),
        input_schema: serde_json::Map::new(),
    };
    let mut base = request("Hi");
    base.tools = vec![tool.clone()];
    base.max_output_tokens = Some(64);
    base.temperature = Some(0.5);
    base.seed = Some(7);
    let variant = |name: &'static str, change: &dyn Fn(&mut ModelRequest)| {
        let mut changed = base.clone();
        change(&mut changed);
        (name, changed)
    };
    let variants = [
        variant("messages", &|r| r.messages = request("Hey").messages),
        variant("tools", &|r| r.tools[0].description = "Look up a parcel.".to_owned()),
        variant("a named toolChoice", &|r| {
            r.tool_choice = ToolChoice::Tool(NamedTool { name: "lookup".to_owned() });
        }),
        variant("toolChoice required", &|r| r.tool_choice = ToolChoice::Required),
        variant("a json responseFormat", &|r| {
            let schema = json!({ "type": "object" }).as_object().cloned().unwrap_or_default();
            r.response_format = ResponseFormat::Json { schema };
        }),
        variant("maxOutputTokens 0", &|r| r.max_output_tokens = Some(0)),
        variant("no maxOutputTokens", &|r| r.max_output_tokens = None),
        variant("temperature 0", &|r| r.temperature = Some(0.0)),
        variant("no temperature", &|r| r.temperature = None),
        variant("seed 8", &|r| r.seed = Some(8)),
        variant("no seed", &|r| r.seed = None),
    ];

    collect(&model, base.clone());
    block_on(model.flush());
    collect(&model, base.clone());
    let reads = cache.reads();
    assert_eq!(reads.len(), 2);
    assert_eq!(reads[1], reads[0], "the base repeated");
    let mut keys = Vec::new();
    for (name, changed) in variants {
        collect(&model, changed);
        let key = cache.reads().pop().unwrap_or_default();
        assert_ne!(key, reads[0], "{name}");
        keys.push(key);
    }
    let count = keys.len();
    keys.sort();
    keys.dedup();
    assert_eq!(keys.len(), count);
}

/// given a caller key that names the current tenant, when the same request streams for acme,
/// globex, acme, then globex, then the port is called after each 1, 2, 2 and 2 times, and acme and
/// globex each replay their own reply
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
