// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The default key of `cached_model` and each field of a model request. From a full request,
//! each variant changes exactly one field: the messages, the tools, the tool choice (a named tool,
//! required), the response format (JSON), the output limit (0, absent), the temperature (0,
//! absent) or the seed (another, absent). Each must read its own key.

mod support;

use futures::executor::block_on;
use lugos_core::{NamedTool, ResponseFormat, ToolChoice, ToolSpec};
use lugos_models::{CachedModelOptions, cached_model};
use serde_json::json;
use support::{Counting, MemoryCache, collect, replying, request, stop};

/// FR-RES17: given a full request and variants that each change exactly one of its fields, when
/// each streams through cachedModel with the default key, then each variant reads its own key,
/// distinct from the base's, and the base repeated reads the same key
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
    let variant = |name: &'static str, change: &dyn Fn(&mut lugos_core::ModelRequest)| {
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
