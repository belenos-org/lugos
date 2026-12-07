// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A cached prompt source's source call that settles while another fetch of its reference starts
//! (divergence D-35): the prompt is cached before the shared source call is let go, so the second
//! fetch finds one or the other and the source is read once. The second fetch starts from the
//! clock's reading, the one caller code that runs between those two steps.

mod support;

use futures::executor::block_on;
use futures::future::FutureExt;
use lugos_core::Clock;
use lugos_models::cached_prompt_source;
use lugos_models::{CachedPromptSource, CachedPromptSourceOptions, PromptRef, PromptSource};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use support::{CountingSource, prompt};

/// A clock whose first reading, once armed, starts a fetch of `reference` on the cache, as a
/// concurrent caller would between two steps of a settling source call.
struct Reentrant {
    cache: Mutex<Option<CachedPromptSource>>,
    reference: PromptRef,
    armed: AtomicBool,
}

impl Clock for Reentrant {
    fn now(&self) -> u64 {
        if self.armed.swap(false, Ordering::SeqCst) {
            let cache = support::lock(&self.cache).clone().expect("the cache");
            assert!(cache.get(&self.reference).now_or_never().is_none_or(|got| got.is_ok()));
        }
        0
    }
}

/// FR-PRT8: given a Rust cached prompt source whose source call is settling, when another fetch of
/// the same reference starts while the prompt is being cached, then it reads the source no second
/// time
#[test]
fn a_fetch_while_the_flight_settles_reads_the_source_once() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let reference = PromptRef::name("triage").label("production");
    let clock = Arc::new(Reentrant {
        cache: Mutex::default(),
        reference: reference.clone(),
        armed: AtomicBool::new(true),
    });
    let options = CachedPromptSourceOptions::new(1_000, clock.clone());
    let cached = cached_prompt_source(source.clone(), options);
    *support::lock(&clock.cache) = Some(cached.clone());
    assert_eq!(block_on(cached.get(&reference)).expect("a prompt").version, "1");
    assert_eq!(source.calls().len(), 1);
}
