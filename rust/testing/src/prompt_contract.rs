// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The runner-agnostic contract suite of prompt sources (ADR 0015, section 8). Cases fail with a
//! text naming the broken rule. A fetch is cancelled by dropping its future, so the reference's
//! abort case has no counterpart (divergence D-3).

use crate::contracts::{ContractCase, same};
use crate::prompts::{Prompt, PromptEntry, PromptNotFound, PromptRef, PromptSourceShape};
use crate::store_contracts::{case, from_json, text};
use lugos_core::{BoxError, ErrorCode, LugosError};
use std::sync::Arc;

const SPACED: &str = "  Sort {ticket} by urgency — été ✓\n";

fn entry(name: &str, version: &str, text: &str, labels: &[&str]) -> PromptEntry {
    let labels = labels.iter().map(|label| (*label).to_owned()).collect();
    PromptEntry {
        name: name.to_owned(),
        version: version.to_owned(),
        text: text.to_owned(),
        labels,
    }
}

fn fixture() -> Vec<PromptEntry> {
    vec![
        entry("triage", "1", SPACED, &["staging"]),
        entry("triage", "2", "Sort {ticket} by age.", &["production"]),
        entry("reply", "1", "Answer {customer} politely.", &[]),
    ]
}

fn prompt(version: &str, text: &str, label: Option<&str>) -> Prompt {
    let label = label.map(str::to_owned);
    Prompt { name: "triage".to_owned(), version: version.to_owned(), text: text.to_owned(), label }
}

async fn get<S: PromptSourceShape>(source: &S, reference: PromptRef) -> Result<Prompt, String> {
    source.get(&reference).await.map_err(text)
}

/// Fails unless the fetch of `reference` fails with an error that `expected` accepts.
async fn rejects<S: PromptSourceShape>(
    what: &str,
    source: &S,
    reference: PromptRef,
    expected: fn(&BoxError) -> bool,
) -> Result<(), String> {
    match source.get(&reference).await {
        Ok(prompt) => Err(format!("{what}: resolved with {prompt:?}")),
        Err(error) if expected(&error) => Ok(()),
        Err(error) => Err(format!("{what}: rejected with {error}")),
    }
}

fn not_found(error: &BoxError) -> bool {
    error.is::<PromptNotFound>()
}

pub(crate) fn config_invalid(error: &BoxError) -> bool {
    error.downcast_ref::<LugosError>().is_some_and(|error| error.code == ErrorCode::ConfigInvalid)
}

async fn version<S: PromptSourceShape>(source: S) -> Result<(), String> {
    let fetched = get(&source, PromptRef::name("triage").version("1")).await?;
    same("triage@1", &fetched, &prompt("1", SPACED, None))
}

async fn label<S: PromptSourceShape>(source: S) -> Result<(), String> {
    let fetched = get(&source, PromptRef::name("triage").label("staging")).await?;
    same("triage#staging", &fetched, &prompt("1", SPACED, Some("staging")))
}

async fn bare<S: PromptSourceShape>(source: S) -> Result<(), String> {
    let bare = get(&source, PromptRef::name("reply")).await?;
    let pinned = get(&source, PromptRef::name("reply").version(&bare.version)).await?;
    let read = (bare.version.as_str(), pinned.text.as_str());
    same("reply then its version", &read, &("1", bare.text.as_str()))
}

async fn missing<S: PromptSourceShape>(source: S) -> Result<(), String> {
    rejects("unknown name", &source, PromptRef::name("missing"), not_found).await?;
    let version = PromptRef::name("triage").version("9");
    rejects("unknown version", &source, version, not_found).await?;
    let label = PromptRef::name("triage").label("beta");
    rejects("unknown label", &source, label, not_found).await
}

async fn both<S: PromptSourceShape>(source: S) -> Result<(), String> {
    let both = PromptRef::name("triage").version("1").label("staging");
    rejects("version and label", &source, both, config_invalid).await
}

async fn repeat<S: PromptSourceShape>(source: S) -> Result<(), String> {
    let first = get(&source, PromptRef::name("triage").version("2")).await?;
    same("second fetch", &get(&source, PromptRef::name("triage").version("2")).await?, &first)?;
    let round_trip: Prompt = from_json(serde_json::to_value(&first).map_err(text)?)?;
    same("JSON round trip", &round_trip, &first)
}

/// The prompt source contract cases. `make_source(prompts)` returns a fresh source holding
/// exactly `prompts`; each case calls it once.
pub fn prompt_source_contract<S, F>(make_source: F) -> Vec<ContractCase>
where
    S: PromptSourceShape + 'static,
    F: Fn(Vec<PromptEntry>) -> S + Send + Sync + 'static,
{
    let make = Arc::new(move || make_source(fixture()));
    vec![
        case(
            "version: a name and a version give that entry, its text unmodified, and no label",
            &make,
            version,
        ),
        case(
            "label: a name and a label give the version the label points to, with label set",
            &make,
            label,
        ),
        case(
            "bare name: a bare name gives a concrete version, whose fetch gives the same text",
            &make,
            bare,
        ),
        case(
            "missing: an unknown name, version or label rejects with a LugosError coded prompt_not_found, never another version",
            &make,
            missing,
        ),
        case(
            "reference: a version and a label together reject with a LugosError coded config_invalid",
            &make,
            both,
        ),
        case("repeat: two fetches of one version are deep-equal and JSON-safe", &make, repeat),
    ]
}
