// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The queues behind `CachedModel::flush()` and `CachedPromptSource::refresh()` driven by several
//! tasks at once, and work queued while queued work runs (divergences D-34 and D-35). A driver
//! left waiting would hang a test, so the drivers run on a `LocalPool` until stalled, or on a
//! thread with a time limit.

mod support;

use futures::executor::{LocalPool, block_on};
use futures::future::{self, FutureExt};
use futures::task::LocalSpawnExt;
use lugos_core::ModelStreamPart;
use lugos_models::{
    CachedModelOptions, CachedPromptSource, CachedPromptSourceOptions, ModelCache, PromptRef,
    PromptSource, cached_model, cached_prompt_source,
};
use std::cell::Cell;
use std::rc::Rc;
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;
use support::{Counting, CountingSource, Gate, ManualClock, MemoryCache, ScriptedCache, prompt};

/// Spawns two drivers made by `drive` on one pool, runs them until stalled, calls `release`,
/// runs them until stalled again, and returns how many completed.
fn two_drivers(drive: impl Fn() -> future::BoxFuture<'static, ()>, release: impl Fn()) -> usize {
    let mut pool = LocalPool::new();
    let done = Rc::new(Cell::new(0));
    for _ in 0..2 {
        let (work, done) = (drive(), Rc::clone(&done));
        pool.spawner().spawn_local(work.map(move |()| done.set(done.get() + 1))).expect("spawned");
    }
    pool.run_until_stalled();
    assert_eq!(done.get(), 0, "both drivers wait on the queued work");
    release();
    pool.run_until_stalled();
    done.get()
}

/// FR-PRT8: given a Rust cached prompt source with a stale entry whose revalidation waits, when
/// two tasks drive refresh() at once and the source answers, then both complete
#[test]
fn two_refresh_drivers_both_complete() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let time = Arc::new(ManualClock::default());
    let cached =
        cached_prompt_source(source.clone(), CachedPromptSourceOptions::new(1, time.clone()));
    let production = PromptRef::name("triage").label("production");
    block_on(cached.get(&production)).expect("a prompt");
    let gate = Gate::new();
    source.gate(Some(gate.clone()));
    time.set(1);
    cached.get(&production).now_or_never().expect("stale at once").expect("a prompt");
    assert_eq!(two_drivers(|| cached.refresh().boxed(), || gate.open()), 2);
}

/// FR-PRT7: given a Rust cached model with a queued write whose set waits, when two tasks drive
/// flush() at once and the set completes, then both complete and the reply is stored once
#[test]
fn two_flush_drivers_both_complete() {
    let gate = Gate::new();
    let memory = MemoryCache::new();
    let (held, stored) = (gate.clone(), memory.clone());
    let waiting = ScriptedCache {
        get: Box::new(|| future::ready(Ok(None)).boxed()),
        set: Box::new(move || {
            let (held, stored) = (held.clone(), stored.clone());
            async move {
                held.wait().await;
                stored.set("k", &[]).await
            }
            .boxed()
        }),
    };
    let reply: Vec<ModelStreamPart> = vec![support::stop(1, 1)];
    let model = cached_model(
        Counting::new("host:large", support::replying(reply)),
        Arc::new(waiting),
        CachedModelOptions::default(),
    );
    support::result(&support::agent(Arc::new(model.clone()), "faq", 1), "Hi");
    assert_eq!(two_drivers(|| model.flush().boxed(), || gate.open()), 2);
    assert_eq!(memory.writes().len(), 1);
}

/// FR-PRT8: given a Rust cached prompt source whose revalidation of one reference reads another
/// stale reference, when refresh() is driven, then the second revalidation is queued without
/// waiting on the first and refresh() runs both
#[test]
fn work_queued_while_queued_work_runs() {
    let slot: Arc<Mutex<Option<CachedPromptSource>>> = Arc::default();
    let reader = Arc::clone(&slot);
    let source = CountingSource::new(move |reference| {
        if reference.label.as_deref() == Some("a") {
            let cached = support::lock(&reader).clone().expect("the cache");
            let other = PromptRef::name("triage").label("b");
            cached.get(&other).now_or_never().expect("cached").expect("a prompt");
        }
        Ok(prompt(reference, "1"))
    });
    let time = Arc::new(ManualClock::default());
    let cached =
        cached_prompt_source(source.clone(), CachedPromptSourceOptions::new(1, time.clone()));
    let (a, b) = (PromptRef::name("triage").label("a"), PromptRef::name("triage").label("b"));
    block_on(cached.get(&b)).expect("a prompt");
    *support::lock(&slot) = Some(cached.clone());
    block_on(cached.get(&a)).expect("a prompt");
    time.set(1);
    cached.get(&a).now_or_never().expect("stale at once").expect("a prompt");
    let (sender, receiver) = mpsc::channel();
    let driven = cached.clone();
    std::thread::spawn(move || {
        block_on(driven.refresh());
        sender.send(()).ok();
    });
    assert!(receiver.recv_timeout(Duration::from_secs(10)).is_ok(), "refresh() completes");
    let labels: Vec<_> = source.calls().iter().map(|call| call.label.clone()).collect();
    let expected = ["b", "a", "a", "b"].map(|label| Some(label.to_owned()));
    assert_eq!(labels, expected);
}
