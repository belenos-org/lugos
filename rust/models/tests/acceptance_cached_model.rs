// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/acceptance/cached-model.test.ts
//!
//! FR-RES16 to FR-RES18 and FR-RES32: cached_model stores only complete replies, replays them
//! with zero usage, and degrades to the port when its cache fails. Rust differences: the write of
//! a complete reply is queued and runs when the test drives `CachedModel::flush()`, where the
//! reference awaits a tick (D-34); a stream's failure is an `error` part and its abort a drop
//! (D-3); a stored part's provider data is a `serde_json::Value` and a stored entry a
//! `Vec<ModelStreamPart>`, so the reference's non-JSON provider data and its entry that is not an
//! array cannot be built (D-34); `on_error` returns `()` and cannot throw (D-34); the default key
//! writes a request's fields in the core's order and an object's keys sorted (D-37).

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use futures::future::{self, FutureExt};
use lugos_core::{Budget, ModelPort, ModelRequest, ModelStreamPart, ToolSpec};
use lugos_models::{CachedModel, CachedModelOptions, ModelCache, cached_model};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{
    Behaviour, Counting, MemoryCache, ScriptedCache, StubTool, collect, failure, part, parts,
    replying, request, stop,
};

fn reply() -> Vec<ModelStreamPart> {
    parts(json!([
        { "type": "provider-data", "source": "host/model", "data": { "thinking": "greet", "signature": "s" } },
        { "type": "text-delta", "delta": "Hello" },
        { "type": "finish", "finishReason": { "unified": "stop" }, "usage": { "inputTokens": 5, "outputTokens": 3 } },
    ]))
}

/// The reference's request: a user's "Hi", temperature 0.
fn hi() -> ModelRequest {
    let mut request = request("Hi");
    request.temperature = Some(0.0);
    request
}

fn model(port: Arc<dyn ModelPort>, cache: Arc<dyn ModelCache>) -> CachedModel {
    cached_model(port, cache, CachedModelOptions::default())
}

/// The errors `on_error` receives, as text.
fn reporting(options: &mut CachedModelOptions) -> Arc<Mutex<Vec<String>>> {
    let errors = Arc::new(Mutex::new(Vec::new()));
    let seen = errors.clone();
    options.on_error =
        Some(Arc::new(move |error: &(dyn std::error::Error + Send + Sync + 'static)| {
            seen.lock().expect("unpoisoned").push(error.to_string());
        }));
    errors
}

/// FR-RES16: given cachedModel over a counting port and a memory cache, when two identical
/// requests stream, then the port is called once, set once with its parts, and the second stream
/// replays them with zero finish usage
#[test]
fn a_stored_reply_is_replayed_with_zero_usage() {
    let port = Counting::new("host:model", replying(reply()));
    let cache = MemoryCache::new();
    let model = model(port.clone(), cache.clone());

    let first = collect(&model, hi());
    block_on(model.flush());
    let second = collect(&model, hi());

    assert_eq!(port.calls(), 1);
    let writes = cache.writes();
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0].1, reply());
    assert_eq!(first, reply());
    let mut replayed = reply();
    replayed[2] = part(json!({
        "type": "finish",
        "finishReason": { "unified": "stop" },
        "usage": { "inputTokens": 0, "outputTokens": 0 },
    }));
    assert_eq!(second, replayed);
    assert_eq!(model.id(), "host:model");
}

/// FR-RES16: given an agent run whose model call is a hit, when the run ends, then its usage
/// event is zero and not estimated
#[test]
fn a_hit_charges_zero_usage() {
    let port = Counting::new(
        "host:model",
        replying(vec![part(json!({ "type": "text-delta", "delta": "Hello" })), stop(5, 3)]),
    );
    let model = model(port.clone(), MemoryCache::new());
    let agent = support::agent(Arc::new(model.clone()), "support", 1);

    support::result(&agent, "Hi");
    block_on(model.flush());
    let events = support::events(&agent, "Hi");

    assert_eq!(port.calls(), 1);
    let usage: Vec<&Value> = events.iter().filter(|event| event["type"] == "usage").collect();
    assert_eq!(
        usage,
        [&json!({ "type": "usage", "usage": { "inputTokens": 0, "outputTokens": 0 } })]
    );
    let last = events.last().expect("an event");
    assert_eq!((&last["type"], &last["output"]), (&json!("run.finished"), &json!("Hello")));
}

/// FR-RES17: given replies ending with finish length, content-filter, other, an error part, a
/// throw, an abort mid-stream, no finish, finish error, finish interrupted, and a stop reply with
/// non-JSON provider data, when each streams through cachedModel, then set is never called
#[test]
fn only_complete_replies_are_stored() {
    let delta = || part(json!({ "type": "text-delta", "delta": "Hel" }));
    let finish =
        |unified: &str| part(json!({ "type": "finish", "finishReason": { "unified": unified } }));
    let error = |message: &str| part(json!({ "type": "error", "error": { "message": message } }));
    // Non-JSON provider data cannot be built: a part's data is a serde_json::Value (D-34).
    let cases: Vec<(&str, Vec<ModelStreamPart>)> = vec![
        ("finish length", vec![delta(), finish("length")]),
        ("finish content-filter", vec![delta(), finish("content-filter")]),
        ("finish other", vec![delta(), finish("other")]),
        ("an error part", vec![delta(), error("x")]),
        ("a throw", vec![delta(), error("connection reset")]),
        ("an abort mid-stream", vec![delta(), stop(5, 3)]),
        ("no finish", vec![delta()]),
        ("finish error", vec![delta(), finish("error")]),
        ("finish interrupted", vec![delta(), finish("interrupted")]),
    ];
    for (name, list) in cases {
        let cache = MemoryCache::new();
        let model = model(Counting::new("host:model", replying(list)), cache.clone());
        let mut stream = model.stream(hi());
        if name == "an abort mid-stream" {
            // A Rust model call is aborted by dropping its stream (D-3).
            assert!(block_on(stream.next()).is_some());
            drop(stream);
        } else {
            block_on(stream.collect::<Vec<_>>());
        }
        block_on(model.flush());
        assert_eq!((name, cache.writes()), (name, vec![]));
    }
}

/// FR-RES17: given a port that breaks the protocol by yielding a part after its finish, when it
/// streams through cachedModel, then every part is yielded and set is never called
#[test]
fn a_part_after_the_finish_is_not_stored() {
    let cache = MemoryCache::new();
    let late = part(json!({ "type": "text-delta", "delta": "late" }));
    let mut list = reply();
    list.push(late);
    let model = model(Counting::new("host:model", replying(list.clone())), cache.clone());
    assert_eq!(collect(&model, hi()), list);
    block_on(model.flush());
    assert_eq!(cache.writes(), vec![]);
}

/// FR-RES17: given requests that differ only in temperature, in one message or in one tool, when
/// each streams, then each gets its own default key
#[test]
fn each_request_gets_its_own_key() {
    let cache = MemoryCache::new();
    let model = model(Counting::new("host:model", replying(reply())), cache.clone());
    let mut warmer = hi();
    warmer.temperature = Some(0.7);
    let hello = {
        let mut request = request("Hello");
        request.temperature = Some(0.0);
        request
    };
    let mut tooled = hi();
    tooled.tools = vec![ToolSpec {
        name: "lookup".to_owned(),
        description: "Look up an order.".to_owned(),
        input_schema: serde_json::Map::new(),
    }];
    for variant in [hi(), warmer, hello, tooled] {
        collect(&model, variant);
    }
    let mut reads = cache.reads();
    assert_eq!(reads.len(), 4);
    reads.sort();
    reads.dedup();
    assert_eq!(reads.len(), 4);
}

/// FR-RES17: given the default key, when a request streams, then the key is the SHA-256 hex digest
/// of JSON.stringify([port.id, request without signal])
#[test]
fn the_default_key_is_the_digest_of_the_request_text() {
    let cache = MemoryCache::new();
    let model = model(Counting::new("host:large", replying(reply())), cache.clone());
    let mut req = hi();
    req.max_output_tokens = Some(64);
    collect(&model, req);
    // The SHA-256 of this text, computed outside lugos (`sha256sum`). A Rust request writes its
    // fields in the core's order, `maxOutputTokens` before `temperature` (D-37), and the number 0
    // as ECMAScript writes it.
    let _text = r#"["host:large",{"messages":[{"role":"user","content":[{"type":"text","text":"Hi"}]}],"tools":[],"toolChoice":"auto","responseFormat":{"type":"text"},"maxOutputTokens":64,"temperature":0}]"#;
    assert_eq!(cache.reads(), ["6b319e8fcada44e1910b75bdabc2052cd983d8436f99994aafb54148254fb285"]);
}

/// FR-RES17: given a caller key, when a request streams, then the key is used verbatim
#[test]
fn a_caller_key_is_used_verbatim() {
    let cache = MemoryCache::new();
    let mut options = CachedModelOptions::default();
    options.key = Some(Arc::new(|_: &ModelRequest| "tenant-a/hello".to_owned()));
    let model =
        cached_model(Counting::new("host:model", replying(reply())), cache.clone(), options);
    collect(&model, hi());
    block_on(model.flush());
    assert_eq!(cache.reads(), ["tenant-a/hello"]);
    let keys: Vec<String> = cache.writes().into_iter().map(|(key, _)| key).collect();
    assert_eq!(keys, ["tenant-a/hello"]);
}

/// FR-RES18: given a cache whose get rejects, when a request streams, then it is a miss: the port
/// streams and onError receives the error
#[test]
fn a_failing_get_is_a_miss() {
    let port = Counting::new("host:model", replying(reply()));
    let cache = ScriptedCache {
        get: Box::new(|| future::ready(Err(failure("store down"))).boxed()),
        set: Box::new(|| future::ready(Ok(())).boxed()),
    };
    let mut options = CachedModelOptions::default();
    let errors = reporting(&mut options);
    let model = cached_model(port.clone(), Arc::new(cache), options);
    assert_eq!(collect(&model, hi()), reply());
    assert_eq!(port.calls(), 1);
    assert_eq!(*errors.lock().expect("unpoisoned"), ["store down"]);
}

/// FR-RES18: given a cache whose set rejects, when a request streams, then every part is
/// delivered and onError receives the error
#[test]
fn a_failing_set_reaches_on_error() {
    let cache = ScriptedCache {
        get: Box::new(|| future::ready(Ok(None)).boxed()),
        set: Box::new(|| future::ready(Err(failure("store full"))).boxed()),
    };
    let mut options = CachedModelOptions::default();
    let errors = reporting(&mut options);
    let model =
        cached_model(Counting::new("host:model", replying(reply())), Arc::new(cache), options);
    assert_eq!(collect(&model, hi()), reply());
    block_on(model.flush());
    assert_eq!(*errors.lock().expect("unpoisoned"), ["store full"]);
}

/// FR-RES18: given a cache whose set never settles, when a request streams, then every part,
/// finish included, is yielded and the stream ends
#[test]
fn a_hanging_set_never_delays_the_stream() {
    let started = Arc::new(Mutex::new(0));
    let counted = started.clone();
    let cache = ScriptedCache {
        get: Box::new(|| future::ready(Ok(None)).boxed()),
        set: Box::new(move || {
            *counted.lock().expect("unpoisoned") += 1;
            future::pending().boxed()
        }),
    };
    let model = cached_model(
        Counting::new("host:model", replying(reply())),
        Arc::new(cache),
        CachedModelOptions::default(),
    );
    assert_eq!(collect(&model, hi()), reply());
    assert!(model.flush().now_or_never().is_none());
    assert_eq!(*started.lock().expect("unpoisoned"), 1);
}

/// FR-RES18: given stored entries with no finish, with two finish parts, with a finish length,
/// with non-JSON provider data, and one that is not an array, when each is read, then each is a
/// miss: the port streams and onError receives one error naming the key
#[test]
fn an_invalid_entry_is_a_miss_reported_with_its_key() {
    // Non-JSON provider data and an entry that is not an array cannot be built (D-34).
    let entries = [
        parts(json!([{ "type": "text-delta", "delta": "Hel" }])),
        vec![part(json!({ "type": "text-delta", "delta": "Hello" })), stop(5, 3), stop(5, 3)],
        parts(json!([
            { "type": "text-delta", "delta": "Hel" },
            { "type": "finish", "finishReason": { "unified": "length" } },
        ])),
    ];
    for entry in entries {
        let port = Counting::new("host:model", replying(reply()));
        let cache = ScriptedCache {
            get: Box::new(move || future::ready(Ok(Some(entry.clone()))).boxed()),
            set: Box::new(|| future::ready(Ok(())).boxed()),
        };
        let mut options = CachedModelOptions::default();
        options.key = Some(Arc::new(|_: &ModelRequest| "entry-key-7".to_owned()));
        let errors = reporting(&mut options);
        let model = cached_model(port.clone(), Arc::new(cache), options);
        assert_eq!(collect(&model, hi()), reply());
        assert_eq!(port.calls(), 1);
        let errors = errors.lock().expect("unpoisoned").clone();
        assert_eq!(errors.len(), 1);
        assert!(errors[0].contains("entry-key-7"), "{errors:?}");
        assert!(errors[0].starts_with("cache_entry_invalid: "), "{errors:?}");
    }
}

/// Answers with a tool call when the last message is the user's, and the answer otherwise.
fn answer_by_request() -> Arc<Counting> {
    let behaviour: Behaviour = Arc::new(|request: ModelRequest| {
        let last = serde_json::to_value(request.messages.last()).expect("JSON");
        let list = if last["role"] == "user" {
            parts(json!([
                { "type": "tool-call", "callId": "c1", "name": "lookup", "input": "{}" },
                { "type": "finish", "finishReason": { "unified": "tool-calls" }, "usage": { "inputTokens": 20, "outputTokens": 10 } },
            ]))
        } else {
            vec![
                part(json!({ "type": "text-delta", "delta": "Your order has shipped." })),
                stop(30, 6),
            ]
        };
        futures::stream::iter(list).boxed()
    });
    Counting::new("host:model", behaviour)
}

fn two_runs(key: Option<lugos_models::KeyFn>) -> usize {
    let port = answer_by_request();
    let mut options = CachedModelOptions::default();
    options.key = key;
    let model = cached_model(port.clone(), MemoryCache::new(), options);
    let mut budget = Budget::new(3);
    budget.max_output_tokens = Some(100);
    let tools = vec![StubTool::returning("lookup", json!("shipped"))];
    let agent = support::agent_with(Arc::new(model.clone()), "support", budget, tools);
    let first = support::result(&agent, "Where is my order?");
    block_on(model.flush());
    let second = support::result(&agent, "Where is my order?");
    block_on(model.flush());
    assert_eq!(first.output, Some(json!("Your order has shipped.")));
    assert_eq!(second.output, Some(json!("Your order has shipped.")));
    port.calls()
}

/// FR-RES32: given an agent with budget maxOutputTokens 100 over cachedModel with the default
/// key, when the run is made twice, then the port is called 3 times: the hit charges zero, so the
/// second request carries 100 and misses
#[test]
fn the_default_key_misses_after_a_zero_charge() {
    assert_eq!(two_runs(None), 3);
}

/// FR-RES32: given the same agent with a caller key that omits maxOutputTokens, when the run is
/// made twice, then the port is called 2 times: both steps of the second run hit
#[test]
fn a_key_without_the_output_limit_hits_both_steps() {
    let key: lugos_models::KeyFn = Arc::new(|request: &ModelRequest| {
        let mut rest = request.clone();
        rest.max_output_tokens = None;
        serde_json::to_string(&rest).expect("JSON")
    });
    assert_eq!(two_runs(Some(key)), 2);
}
