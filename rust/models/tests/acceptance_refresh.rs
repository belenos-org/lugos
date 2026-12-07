// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT8 (M18; ADR 0021, section 4): a Rust cached prompt source returns a stale entry at once
//! and queues its revalidation, which calls the source when the caller drives `refresh()`
//! (divergence D-35); concurrent misses of one reference share one source call.

mod support;

use futures::executor::block_on;
use futures::future::{self, FutureExt};
use lugos_models::{CachedPromptSourceOptions, PromptRef, PromptSource, cached_prompt_source};
use std::sync::Arc;
use support::{CountingSource, Gate, ManualClock, prompt};

/// FR-PRT8: given a Rust cached prompt source with a stale entry, and two concurrent misses, when
/// get, then refresh() driven, then get returns the stale prompt at once; after refresh() the next
/// get returns the fresh one; the two misses read the source once
#[test]
fn stale_at_once_fresh_after_refresh_and_one_read_per_miss() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let time = Arc::new(ManualClock::default());
    let cached =
        cached_prompt_source(source.clone(), CachedPromptSourceOptions::new(1_000, time.clone()));
    let production = PromptRef::name("triage").label("production");
    assert_eq!(block_on(cached.get(&production)).expect("a prompt").version, "1");

    // Stale: returned at once, even while the source would hang.
    source.answer(|reference| Ok(prompt(reference, "2")));
    let gate = Gate::new();
    source.gate(Some(gate.clone()));
    time.set(1_000);
    let stale = cached.get(&production).now_or_never().expect("returned at once");
    assert_eq!(stale.expect("a prompt").version, "1");
    assert_eq!(source.calls().len(), 1, "the revalidation waits for refresh()");
    gate.open();
    block_on(cached.refresh());
    assert_eq!(source.calls().len(), 2);
    time.set(1_500);
    assert_eq!(block_on(cached.get(&production)).expect("a prompt").version, "2");

    // Two concurrent misses of one reference read the source once.
    let gate = Gate::new();
    source.gate(Some(gate.clone()));
    let staging = PromptRef::name("triage").label("staging");
    let (mut one, mut two) = (cached.get(&staging), cached.get(&staging));
    assert!((&mut one).now_or_never().is_none());
    assert!((&mut two).now_or_never().is_none());
    gate.open();
    let (one, two) = block_on(future::join(one, two));
    assert_eq!(
        (one.expect("a prompt").version, two.expect("a prompt").version),
        ("2".to_owned(), "2".to_owned())
    );
    assert_eq!(source.calls().len(), 3);
}
