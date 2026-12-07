// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT7 (M18; ADR 0021, section 4): a Rust cached model queues the write of a complete reply,
//! which runs only when the caller drives `CachedModel::flush()` (divergence D-34), so a cache
//! whose `set` hangs or fails never delays a run nor reaches it.

mod support;

use futures::executor::block_on;
use futures::future::{self, FutureExt};
use lugos_core::{ModelStreamPart, StopReason};
use lugos_models::{CachedModelOptions, cached_model};
use serde_json::json;
use std::sync::{Arc, Mutex};
use support::{Counting, Gate, MemoryCache, ScriptedCache, failure, part, replying, stop};

fn reply() -> Vec<ModelStreamPart> {
    vec![part(json!({ "type": "text-delta", "delta": "We open at 9." })), stop(40, 5)]
}

/// FR-PRT7: given a Rust cached model with a cache whose set hangs, and one whose set fails, when
/// a run reads the stream to its end, then flush() is driven, then the run ends without waiting on
/// set; the reply is stored only once flush() runs; a failing set reaches on_error, never the run
#[test]
fn writes_wait_for_flush_and_failures_go_to_on_error() {
    // A set that hangs until the test opens its gate, over a memory cache.
    let gate = Gate::new();
    let memory = MemoryCache::new();
    let (held, stored) = (gate.clone(), memory.clone());
    let hanging = ScriptedCache {
        get: Box::new(|| future::ready(Ok(None)).boxed()),
        set: Box::new(move || {
            let (held, stored) = (held.clone(), stored.clone());
            async move {
                held.wait().await;
                use lugos_models::ModelCache;
                stored.set("k", &reply()).await
            }
            .boxed()
        }),
    };
    let model = cached_model(
        Counting::new("host:large", replying(reply())),
        Arc::new(hanging),
        CachedModelOptions::default(),
    );
    let agent = support::agent(Arc::new(model.clone()), "faq", 1);
    let result = support::result(&agent, "When do you open?");
    assert_eq!(
        (result.stop_reason, result.output),
        (Some(StopReason::End), Some(json!("We open at 9.")))
    );
    assert_eq!(memory.writes(), vec![], "nothing is stored before flush()");
    let mut flush = model.flush().boxed();
    assert!((&mut flush).now_or_never().is_none(), "flush() waits on the hanging set");
    gate.open();
    block_on(flush);
    assert_eq!(memory.writes(), vec![("k".to_owned(), reply())]);

    // A set that fails: the run ends as usual and the failure reaches on_error at flush().
    let failing = ScriptedCache {
        get: Box::new(|| future::ready(Ok(None)).boxed()),
        set: Box::new(|| future::ready(Err(failure("store full"))).boxed()),
    };
    let errors = Arc::new(Mutex::new(Vec::new()));
    let seen = errors.clone();
    let mut options = CachedModelOptions::default();
    options.on_error =
        Some(Arc::new(move |error: &(dyn std::error::Error + Send + Sync + 'static)| {
            seen.lock().expect("unpoisoned").push(error.to_string());
        }));
    let model =
        cached_model(Counting::new("host:large", replying(reply())), Arc::new(failing), options);
    let result =
        support::result(&support::agent(Arc::new(model.clone()), "faq", 1), "When do you open?");
    assert_eq!((result.stop_reason, result.error), (Some(StopReason::End), None));
    assert_eq!(*errors.lock().expect("unpoisoned"), Vec::<String>::new());
    block_on(model.flush());
    assert_eq!(*errors.lock().expect("unpoisoned"), ["store full"]);
}
