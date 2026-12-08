// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! A cached prompt source keeps one entry and one source call per reference. Written during the
//! M18 wave-3 adversarial window (ADR 0020, section 1): the reference tests of the same name are
//! not yet in the pin.

mod support;

use futures::executor::block_on;
use lugos_models::{CachedPromptSourceOptions, PromptRef, PromptSource, cached_prompt_source};
use lugos_testing::fixed_clock;
use std::sync::Arc;
use support::{CountingSource, prompt};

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
