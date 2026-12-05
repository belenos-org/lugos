// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/testing/test/usage/check-a-prompt-source-with-the-contract.test.ts
//!
//! Task: check the prompt source your application reads its instructions from (a registry
//! client, files) with `prompt_source_contract`, and use `memory_prompt_source` in tests.
//! `make_source(prompts)` returns a source holding exactly `prompts`. A fetch is cancelled by
//! dropping its future, so the contract has no abort case (divergence D-3).

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::BoxError;
use lugos_testing::{
    ContractCase, Prompt, PromptEntry, PromptNotFound, PromptRef, PromptSourceShape,
    memory_prompt_source, prompt_source_contract,
};
use support::{failing, run_case};

fn contract() -> Vec<ContractCase> {
    prompt_source_contract(memory_prompt_source)
}

fn passes(name: &str) {
    assert_eq!(run_case(&contract(), name), Ok(()));
}

/// it(name, run)
#[test]
fn every_case_registered_as_a_test_passes() {
    // Each case is registered as a test of its own below; here, every case the contract lists.
    let cases = contract();
    assert_eq!(cases.len(), 6);
    assert_eq!(failing(&cases), Vec::<String>::new());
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

fn entry(name: &str, version: &str, text: &str, labels: &[&str]) -> PromptEntry {
    PromptEntry {
        name: name.to_owned(),
        version: version.to_owned(),
        text: text.to_owned(),
        labels: labels.iter().map(|label| (*label).to_owned()).collect(),
    }
}

/// given memoryPromptSource, when prompts are read by version, label and bare name, then each
/// resolves to a concrete version and a missing one rejects with prompt_not_found
#[test]
fn read_by_version_label_and_bare_name() {
    block_on(async {
        let prompts = memory_prompt_source(vec![
            entry("triage", "1", "Sort the ticket.", &["staging"]),
            entry("triage", "2", "Sort the ticket by urgency.", &["production"]),
        ]);
        let production = PromptRef::name("triage").label("production");
        assert_eq!(
            prompts.get(&production).await.unwrap(),
            Prompt {
                name: "triage".to_owned(),
                version: "2".to_owned(),
                text: "Sort the ticket by urgency.".to_owned(),
                label: Some("production".to_owned()),
            }
        );
        // The last one listed.
        assert_eq!(prompts.get(&PromptRef::name("triage")).await.unwrap().version, "2");
        let first = PromptRef::name("triage").version("1");
        assert_eq!(prompts.get(&first).await.unwrap().text, "Sort the ticket.");
        let canary = PromptRef::name("triage").label("canary");
        let error = prompts.get(&canary).await.unwrap_err();
        assert_eq!(
            error.downcast_ref::<PromptNotFound>().map(PromptNotFound::code),
            Some("prompt_not_found")
        );
    });
}

/// The error a source author meets most: an unknown label quietly serves another version.
struct Newest(lugos_testing::MemoryPromptSource);

impl PromptSourceShape for Newest {
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>> {
        async move {
            match self.0.get(reference).await {
                Ok(prompt) => Ok(prompt),
                Err(_) => self.0.get(&PromptRef::name(&reference.name)).await,
            }
        }
        .boxed()
    }
}

/// given a source that falls back to the newest version for an unknown label, when the contract
/// runs, then the missing case fails
#[test]
fn a_source_falling_back_to_the_newest_version_fails_missing() {
    let failed = failing(&prompt_source_contract(|prompts| Newest(memory_prompt_source(prompts))));
    assert!(failed.contains(
        &"missing: an unknown name, version or label rejects with a LugosError coded prompt_not_found, never another version"
            .to_owned()
    ));
    assert_eq!(failing(&contract()), Vec::<String>::new());
}
