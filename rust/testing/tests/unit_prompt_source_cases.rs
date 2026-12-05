// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/contracts/prompt-source-cases.test.ts
//!
//! The cases of `prompt_source_contract` (ADR 0015, section 8): `memory_prompt_source` passes
//! every case, and each planted adapter fails the case that names its violation (M10 G-2). Rust
//! has no abort case: a fetch is cancelled by dropping its future (divergence D-3).

mod support;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::BoxError;
use lugos_testing::{
    MemoryPromptSource, Prompt, PromptEntry, PromptNotFound, PromptRef, PromptSourceShape,
    memory_prompt_source, prompt_source_contract,
};
use support::failing;

/// The rule a planted source breaks.
#[derive(Clone, Copy)]
enum Plant {
    /// An unknown label falls back to the newest version of the name.
    NewestForUnknownLabel,
    /// The text is trimmed.
    Trimming,
    /// An unknown name resolves to an empty prompt.
    ResolvingUnknownName,
}

struct Planted(MemoryPromptSource, Plant);

impl PromptSourceShape for Planted {
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>> {
        async move {
            let fetched = self.0.get(reference).await;
            match (self.1, fetched) {
                (Plant::NewestForUnknownLabel, Err(_)) if reference.label.is_some() => {
                    self.0.get(&PromptRef::name(&reference.name)).await
                }
                (Plant::Trimming, Ok(prompt)) => {
                    Ok(Prompt { text: prompt.text.trim().to_owned(), ..prompt })
                }
                (Plant::ResolvingUnknownName, Err(error))
                    if error.is::<PromptNotFound>()
                        && reference.version.is_none()
                        && reference.label.is_none() =>
                {
                    let name = reference.name.clone();
                    Ok(Prompt { name, version: "1".to_owned(), text: String::new(), label: None })
                }
                (_, fetched) => fetched,
            }
        }
        .boxed()
    }
}

fn planted(plant: Plant) -> impl Fn(Vec<PromptEntry>) -> Planted + Send + Sync + 'static {
    move |prompts| Planted(memory_prompt_source(prompts), plant)
}

fn prefixed(failed: &[String], prefix: &str) -> bool {
    failed.iter().any(|name| name.starts_with(prefix))
}

/// FR-RES23: given promptSourceContract, when it runs on memoryPromptSource and on three planted
/// adapters (newest version for an unknown label, trimmed text, an unknown name resolved), then
/// every case passes on memoryPromptSource and each planted adapter fails at least the case
/// naming its violation
#[test]
fn memory_source_passes_and_each_planted_source_fails_its_case() {
    let cases = prompt_source_contract(memory_prompt_source);
    let prefixes: Vec<&str> =
        cases.iter().map(|case| case.name.split(": ").next().unwrap_or_default()).collect();
    assert_eq!(prefixes, ["version", "label", "bare name", "missing", "reference", "repeat"]);
    assert_eq!(failing(&cases), Vec::<String>::new());
    let newest = failing(&prompt_source_contract(planted(Plant::NewestForUnknownLabel)));
    assert!(prefixed(&newest, "missing: "), "{newest:?}");
    let trimming = failing(&prompt_source_contract(planted(Plant::Trimming)));
    assert!(prefixed(&trimming, "version: "), "{trimming:?}");
    let resolving = failing(&prompt_source_contract(planted(Plant::ResolvingUnknownName)));
    assert_eq!(resolving.len(), 1, "{resolving:?}");
    assert!(prefixed(&resolving, "missing: "), "{resolving:?}");
}
