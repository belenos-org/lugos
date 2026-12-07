// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/models/test/acceptance/cached-prompt-source.test.ts
//!
//! FR-RES23 to FR-RES26: the prompt source port, and cached_prompt_source, which keeps serving a
//! prompt while its source is slow or down. Rust differences: a stale entry's revalidation is
//! queued and calls the source when the test drives `refresh()`, where the reference starts it at
//! once (D-35); a fetch is aborted by dropping its future, and a prompt source gets no signal, so
//! the tests of a signal's reason, and the contract's abort case, have no counterpart (D-3); a
//! `PromptRef` may hold a version and a label, which `get` refuses at run time, and `max_age_ms`
//! is a `u64` (D-35); `on_error` returns `()` and cannot throw (D-35).

mod support;

use futures::executor::block_on;
use futures::future::{self, FutureExt};
use lugos_core::{BoxError, ErrorCode, LugosError};
use lugos_models::{
    CachedPromptSource, CachedPromptSourceOptions, Prompt, PromptNotFound, PromptRef, PromptSource,
    cached_prompt_source,
};
use lugos_testing::{ContractCase, fixed_clock, memory_prompt_source, prompt_source_contract};
use std::sync::{Arc, Mutex};
use support::{Bridge, CountingSource, Gate, ManualClock, Memory, failure, prompt};

fn options(max_age_ms: u64, clock: Arc<dyn lugos_core::Clock>) -> CachedPromptSourceOptions {
    CachedPromptSourceOptions::new(max_age_ms, clock)
}

fn fixed() -> Arc<dyn lugos_core::Clock> {
    Arc::new(fixed_clock(0, 0))
}

fn bundled() -> Prompt {
    Prompt {
        name: "triage".to_owned(),
        version: "bundled-1".to_owned(),
        text: "Sort the tickets.".to_owned(),
        label: None,
    }
}

fn get(source: &CachedPromptSource, reference: &PromptRef) -> Result<Prompt, BoxError> {
    block_on(source.get(reference))
}

fn reporting(options: &mut CachedPromptSourceOptions) -> Arc<Mutex<Vec<String>>> {
    let errors = Arc::new(Mutex::new(Vec::new()));
    let seen = errors.clone();
    options.on_error =
        Some(Arc::new(move |error: &(dyn std::error::Error + Send + Sync + 'static)| {
            seen.lock().expect("unpoisoned").push(error.to_string());
        }));
    errors
}

fn production() -> PromptRef {
    PromptRef::name("triage").label("production")
}

/// FR-RES23: given memoryPromptSource and promptSourceContract from @lugos/testing, typed
/// structurally, when they meet PromptSource in a type test, then the shapes are mutually
/// assignable and the contract accepts a PromptSource
#[test]
fn the_shapes_match_lugos_testing() {
    // Rust types are nominal: the shapes have the same fields, so each converts to the other
    // field for field, and the contract checks a PromptSource through a one-line bridge.
    let reference = lugos_testing::PromptRef::name("triage").version("1");
    assert_eq!(support::to_models(&reference), PromptRef::name("triage").version("1"));
    let fetched = support::to_testing(bundled());
    assert_eq!(fetched.version, "bundled-1");
    let cases = prompt_source_contract(|prompts| Bridge(Memory(memory_prompt_source(prompts))));
    assert_eq!(support_failures(&cases), Vec::<String>::new());
    // A reference holding both is built, and refused at run time (D-35).
    let both = PromptRef::name("triage").version("1").label("production");
    assert_eq!(both.name, "triage");
}

fn support_failures(cases: &[ContractCase]) -> Vec<String> {
    cases
        .iter()
        .filter(|case| block_on(case.run()).is_err())
        .map(|case| case.name.clone())
        .collect()
}

/// FR-RES24: given cachedPromptSource over a counting source and a fixedClock, maxAgeMs 60000,
/// when a version is fetched twice, the second time after the clock moved by 10⁹ ms, then the
/// source is called once and both results are deep-equal
#[test]
fn a_version_never_expires() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "3")));
    let cached = cached_prompt_source(
        source.clone(),
        options(60_000, Arc::new(fixed_clock(0, 1_000_000_000))),
    );
    let reference = PromptRef::name("triage").version("3");
    let first = get(&cached, &reference).expect("a prompt");
    let second = get(&cached, &reference).expect("a prompt");
    assert_eq!(source.calls().len(), 1);
    assert_eq!(second, first);
    assert_eq!(
        first,
        Prompt {
            name: "triage".to_owned(),
            version: "3".to_owned(),
            text: "Sort the tickets (v3).".to_owned(),
            label: None
        }
    );
}

/// FR-RES25: given a label the counting source moves from version 1 to 2 after the first fetch,
/// maxAgeMs 60000, when it is fetched at t = 0, 59,999, 60,000 and after the revalidation
/// settles, then 5 concurrent fetches of a new label, then the versions are 1, 1 with no source
/// call, 1 stale with one revalidation started, and 2; a stale fetch during the revalidation
/// starts no second one; the concurrent fetches make one source call
#[test]
fn a_label_is_served_stale_while_one_revalidation_runs() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let time = Arc::new(ManualClock::default());
    let cached = cached_prompt_source(source.clone(), options(60_000, time.clone()));
    let reference = production();

    assert_eq!(get(&cached, &reference).expect("a prompt").version, "1");
    assert_eq!(source.calls().len(), 1);
    source.answer(|reference| Ok(prompt(reference, "2")));

    time.set(59_999);
    assert_eq!(get(&cached, &reference).expect("a prompt").version, "1");
    assert_eq!(source.calls().len(), 1);

    time.set(60_000);
    let gate = Gate::new();
    source.gate(Some(gate.clone()));
    assert_eq!(get(&cached, &reference).expect("a prompt"), prompt(&reference, "1"));
    // The revalidation is queued: it calls the source once refresh() is driven (D-35).
    let mut refresh = cached.refresh().boxed();
    assert!((&mut refresh).now_or_never().is_none());
    assert_eq!(source.calls().len(), 2);
    assert_eq!(get(&cached, &reference).expect("a prompt").version, "1");
    assert_eq!(source.calls().len(), 2);
    gate.open();
    block_on(refresh);
    assert_eq!(get(&cached, &reference).expect("a prompt").version, "2");
    assert_eq!(source.calls().len(), 2);

    let staging = PromptRef::name("triage").label("staging");
    let concurrent = block_on(future::join_all((0..5).map(|_| cached.get(&staging))));
    assert_eq!(source.calls().len(), 3);
    let versions: Vec<String> =
        concurrent.into_iter().map(|prompt| prompt.expect("a prompt").version).collect();
    assert_eq!(versions, ["2"; 5]);
}

/// FR-RES26: given a bare name, when it is fetched within and past maxAgeMs, then it is cached
/// for maxAgeMs like a label
#[test]
fn a_bare_name_expires_like_a_label() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "4")));
    let time = Arc::new(ManualClock::default());
    let cached = cached_prompt_source(source.clone(), options(10, time.clone()));
    let bare = PromptRef::name("triage");
    get(&cached, &bare).expect("a prompt");
    time.set(9);
    get(&cached, &bare).expect("a prompt");
    assert_eq!(source.calls().len(), 1);
    time.set(10);
    get(&cached, &bare).expect("a prompt");
    block_on(cached.refresh());
    assert_eq!(source.calls().len(), 2);
}

/// FR-RES26: given a source that rejects with an Error, when a prompt is fetched twice, then each
/// miss rejects with that error and the next fetch calls the source again
#[test]
fn failures_are_never_cached() {
    let source = CountingSource::new(|_| Err(failure("registry unreachable")));
    let cached = cached_prompt_source(source.clone(), options(60_000, fixed()));
    let reference = PromptRef::name("triage").version("1");
    for _ in 0..2 {
        let error = get(&cached, &reference).expect_err("a failure");
        assert_eq!(error.to_string(), "registry unreachable");
    }
    assert_eq!(source.calls().len(), 2);
}

/// FR-RES26: given a source that rejects with a LugosError coded prompt_not_found and a fallback,
/// when a missing prompt is fetched, then the rejection is never replaced and the fallback is not
/// called
#[test]
fn prompt_not_found_is_never_replaced() {
    let source = CountingSource::new(|_| {
        Err(PromptNotFound { message: "no prompt triage@9".to_owned() }.into())
    });
    let asked = Arc::new(Mutex::new(Vec::<PromptRef>::new()));
    let recorded = asked.clone();
    let mut options = options(60_000, fixed());
    options.fallback = Some(Arc::new(move |reference: &PromptRef| {
        recorded.lock().expect("unpoisoned").push(reference.clone());
        bundled()
    }));
    let cached = cached_prompt_source(source, options);
    let error = get(&cached, &PromptRef::name("triage").version("9")).expect_err("a failure");
    assert_eq!(
        error.downcast_ref::<PromptNotFound>().map(|error| error.message.as_str()),
        Some("no prompt triage@9")
    );
    assert!(asked.lock().expect("unpoisoned").is_empty());
}

/// FR-RES26: given a source that fails with an Error on a miss and a fallback, when a prompt is
/// fetched, then the fallback prompt is returned unmodified with its own version, onError
/// receives the failure, and it is not cached
#[test]
fn the_fallback_answers_a_failed_miss_uncached() {
    let source = CountingSource::new(|_| Err(failure("registry unreachable")));
    let mut options = options(60_000, fixed());
    options.fallback = Some(Arc::new(|_: &PromptRef| bundled()));
    let errors = reporting(&mut options);
    let cached = cached_prompt_source(source.clone(), options);
    assert_eq!(get(&cached, &production()).expect("the fallback"), bundled());
    assert_eq!(*errors.lock().expect("unpoisoned"), ["registry unreachable"]);
    source.answer(|reference| Ok(prompt(reference, "7")));
    assert_eq!(get(&cached, &production()).expect("a prompt").version, "7");
    assert_eq!(source.calls().len(), 2);
}

/// FR-RES26: given a cached label whose revalidation rejects, when it is fetched stale, then the
/// stale entry is kept and onError is called once
#[test]
fn a_failed_revalidation_keeps_the_stale_entry() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let time = Arc::new(ManualClock::default());
    let mut options = options(1_000, time.clone());
    let errors = reporting(&mut options);
    let cached = cached_prompt_source(source.clone(), options);
    let fresh = get(&cached, &production()).expect("a prompt");

    source.answer(|_| Err(failure("registry unreachable")));
    time.set(5_000);
    assert_eq!(get(&cached, &production()).expect("a prompt"), fresh);
    block_on(cached.refresh());
    assert_eq!(*errors.lock().expect("unpoisoned"), ["registry unreachable"]);
    assert_eq!(get(&cached, &production()).expect("a prompt"), fresh);
    // That fetch queued the next revalidation, which waits for refresh() (D-35).
    assert_eq!(source.calls().len(), 2);
}

/// FR-RES26: given a reference with both version and label, or maxAgeMs -1, when it is fetched or
/// built, then each fails with a LugosConfigError
#[test]
fn both_a_version_and_a_label_is_a_config_error() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let cached = cached_prompt_source(source.clone(), options(0, fixed()));
    let both = PromptRef::name("triage").version("1").label("production");
    let error = get(&cached, &both).expect_err("a failure");
    let code = error.downcast_ref::<LugosError>().map(|error| error.code);
    assert_eq!(code, Some(ErrorCode::ConfigInvalid));
    assert!(source.calls().is_empty());
    // `max_age_ms` is a u64: -1, NaN and Infinity cannot be given (D-35).
}

/// FR-RES26: given two concurrent fetches of one label on a miss, the first's signal aborted while
/// the source call runs, when they settle, then the first rejects with its signal.reason, the
/// second resolves, the source is called once without a signal, and its result is cached
#[test]
fn a_dropped_fetch_leaves_the_shared_call_to_the_other() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let gate = Gate::new();
    source.gate(Some(gate.clone()));
    let cached = cached_prompt_source(source.clone(), options(60_000, fixed()));
    let reference = production();
    // The first fetch is aborted by dropping it (D-3).
    let mut first = cached.get(&reference);
    let mut second = cached.get(&reference);
    assert!((&mut first).now_or_never().is_none());
    assert!((&mut second).now_or_never().is_none());
    drop(first);
    gate.open();
    assert_eq!(block_on(second).expect("a prompt").version, "1");
    assert_eq!(source.calls(), [reference.clone()]);
    assert_eq!(get(&cached, &reference).expect("a prompt").version, "1");
    assert_eq!(source.calls().len(), 1);
}

/// FR-RES26: given an abandoned miss, when its source call settles, then its result is cached for
/// the next fetch
#[test]
fn an_abandoned_miss_is_cached_for_the_next_fetch() {
    let source = CountingSource::new(|reference| Ok(prompt(reference, "1")));
    let gate = Gate::new();
    source.gate(Some(gate.clone()));
    let cached = cached_prompt_source(source.clone(), options(60_000, fixed()));
    let reference = PromptRef::name("triage").version("1");
    let mut abandoned = cached.get(&reference);
    assert!((&mut abandoned).now_or_never().is_none());
    drop(abandoned);
    gate.open();
    // The shared call is kept: the next fetch drives it to its end, and does not call again.
    assert_eq!(get(&cached, &reference).expect("a prompt").version, "1");
    assert_eq!(get(&cached, &reference).expect("a prompt").version, "1");
    assert_eq!(source.calls().len(), 1);
}

fn contract() -> Vec<ContractCase> {
    prompt_source_contract(|prompts| {
        Bridge(cached_prompt_source(
            Arc::new(Memory(memory_prompt_source(prompts))),
            options(0, fixed()),
        ))
    })
}

fn passes(name: &str) {
    let cases = contract();
    let case = cases.iter().find(|case| case.name == name).expect("the case exists");
    assert_eq!(block_on(case.run()), Ok(()));
}

/// it(name, run)
#[test]
fn every_case_passes() {
    // Each case is registered as a test of its own below; here, every case the contract lists.
    assert_eq!(support_failures(&contract()), Vec::<String>::new());
}

/// version: a name and a version give that entry, its text unmodified, and no label
#[test]
fn version_case() {
    passes("version: a name and a version give that entry, its text unmodified, and no label");
}

/// label: a name and a label give the version the label points to, with label set
#[test]
fn label_case() {
    passes("label: a name and a label give the version the label points to, with label set");
}

/// bare name: a bare name gives a concrete version, whose fetch gives the same text
#[test]
fn bare_name_case() {
    passes("bare name: a bare name gives a concrete version, whose fetch gives the same text");
}

/// missing: an unknown name, version or label rejects with a LugosError coded prompt_not_found,
/// never another version
#[test]
fn missing_case() {
    passes(
        "missing: an unknown name, version or label rejects with a LugosError coded prompt_not_found, never another version",
    );
}

/// reference: a version and a label together reject with a LugosError coded config_invalid
#[test]
fn reference_case() {
    passes(
        "reference: a version and a label together reject with a LugosError coded config_invalid",
    );
}

/// repeat: two fetches of one version are deep-equal and JSON-safe
#[test]
fn repeat_case() {
    passes("repeat: two fetches of one version are deep-equal and JSON-safe");
}
