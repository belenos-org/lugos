// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/acceptance/prompt-cache-keys.test.ts
//!
//! FR-RES24 to FR-RES26 (M12; ADR 0015, sections 2 and 8): a cached prompt source keys each
//! reference apart, version included, keeps one key's source call from holding up another, and
//! lets a failed revalidation be retried. A stale entry is revalidated through `refresh()`, where
//! the reference lets its started call settle on its own (divergence D-35).

mod support;

use futures::executor::block_on;
use futures::future::{BoxFuture, FutureExt};
use lugos_core::BoxError;
use lugos_models::{
    CachedPromptSourceOptions, Prompt, PromptRef, PromptSource, cached_prompt_source,
};
use lugos_testing::fixed_clock;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use support::{CountingSource, Gate, ManualClock, lock, prompt};

/// A source that records each reference it is asked, waits for that reference's gate if it has
/// one, and answers version 1 for production, 2 for any other reference.
#[derive(Default)]
struct GatedSource {
    calls: Mutex<Vec<PromptRef>>,
    gates: Mutex<HashMap<PromptRef, Gate>>,
}

impl PromptSource for GatedSource {
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>> {
        lock(&self.calls).push(reference.clone());
        let gate = lock(&self.gates).get(reference).cloned();
        async move {
            if let Some(gate) = gate {
                gate.wait().await;
            }
            let production = reference.label.as_deref() == Some("production");
            Ok(prompt(reference, if production { "1" } else { "2" }))
        }
        .boxed()
    }
}

/// given one cachedPromptSource, when triage is fetched at version 1, at version 2 and by its bare
/// name, then the source is called three times and each fetch gets its own text
#[test]
fn each_version_and_the_bare_name_have_their_own_entry() {
    let source = CountingSource::new(|reference| {
        Ok(prompt(reference, reference.version.as_deref().unwrap_or("3")))
    });
    let cached = cached_prompt_source(
        source.clone(),
        CachedPromptSourceOptions::new(60_000, Arc::new(fixed_clock(0, 0))),
    );
    let references = [
        PromptRef::name("triage").version("1"),
        PromptRef::name("triage").version("2"),
        PromptRef::name("triage"),
    ];

    let texts: Vec<String> = references
        .iter()
        .map(|reference| block_on(cached.get(reference)).expect("a prompt").text)
        .collect();

    assert_eq!(source.calls(), references);
    assert_eq!(
        texts,
        ["Sort the tickets (v1).", "Sort the tickets (v2).", "Sort the tickets (v3)."]
    );
}

/// given a miss of one reference whose source call waits on a gate, when another reference is
/// fetched, then it resolves first with its own prompt and the source is called once for each
#[test]
fn a_waiting_reference_does_not_hold_up_another() {
    let source = Arc::new(GatedSource::default());
    let production = PromptRef::name("triage").label("production");
    let staging = PromptRef::name("triage").label("staging");
    let gate = Gate::new();
    lock(&source.gates).insert(production.clone(), gate.clone());
    let cached = cached_prompt_source(
        source.clone(),
        CachedPromptSourceOptions::new(60_000, Arc::new(fixed_clock(0, 0))),
    );

    let mut first = cached.get(&production);
    assert!((&mut first).now_or_never().is_none());
    let second =
        cached.get(&staging).now_or_never().expect("staging resolves while production waits");
    assert_eq!(second.expect("a prompt"), prompt(&staging, "2"));
    gate.open();
    assert_eq!(block_on(first).expect("a prompt").version, "1");
    assert_eq!(*lock(&source.calls), [production, staging]);
}

/// given a cached label whose revalidation rejected, when the source recovers and the label is
/// fetched stale again, then that revalidation replaces the stale entry and the next fetch gets the
/// new version
#[test]
fn a_revalidation_after_a_failed_one_replaces_the_stale_entry() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let time = Arc::new(ManualClock::default());
    let errors = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = errors.clone();
    let mut options = CachedPromptSourceOptions::new(1_000, time.clone());
    options.on_error =
        Some(Arc::new(move |error: &(dyn std::error::Error + Send + Sync + 'static)| {
            lock(&seen).push(error.to_string());
        }));
    let cached = cached_prompt_source(source.clone(), options);
    let production = PromptRef::name("triage").label("production");
    assert_eq!(block_on(cached.get(&production)).expect("a prompt").version, "1");

    source.answer(|_| Err(support::failure("registry unreachable")));
    time.set(5_000);
    assert_eq!(block_on(cached.get(&production)).expect("a prompt").version, "1");
    block_on(cached.refresh());
    assert_eq!(*lock(&errors), ["registry unreachable"]);

    source.answer(|reference| Ok(prompt(reference, "2")));
    assert_eq!(block_on(cached.get(&production)).expect("a prompt").version, "1");
    block_on(cached.refresh());
    assert_eq!(block_on(cached.get(&production)).expect("a prompt").version, "2");
    assert_eq!(source.calls().len(), 3);
    assert_eq!(*lock(&errors), ["registry unreachable"]);
}
