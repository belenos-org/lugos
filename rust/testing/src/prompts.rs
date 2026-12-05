// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! An in-memory prompt source for offline tests and examples (ADR 0015, sections 2 and 8), and
//! the prompt source's shape, which the prompt-source contract checks.

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use lugos_core::{BoxError, LugosError};
use serde::{Deserialize, Serialize};
use std::fmt;

/// One prompt of a fixture: a version of a name, and the labels that point to it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptEntry {
    /// The prompt's name.
    pub name: String,
    /// The version.
    pub version: String,
    /// The text, unmodified.
    pub text: String,
    /// The labels that point to this version.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub labels: Vec<String>,
}

/// A reference to a prompt: a name, with a version or a label (the two are exclusive), or bare.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[non_exhaustive]
pub struct PromptRef {
    /// The prompt's name.
    pub name: String,
    /// A version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// A label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

impl PromptRef {
    /// The bare name `name`: a source resolves it to a concrete version.
    #[must_use]
    pub fn name(name: &str) -> Self {
        Self { name: name.to_owned(), ..Self::default() }
    }

    /// The same reference at `version`.
    #[must_use]
    pub fn version(mut self, version: &str) -> Self {
        self.version = Some(version.to_owned());
        self
    }

    /// The same reference through `label`.
    #[must_use]
    pub fn label(mut self, label: &str) -> Self {
        self.label = Some(label.to_owned());
        self
    }
}

/// A fetched prompt: the concrete version, its text, and the label it was reached through.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Prompt {
    /// The prompt's name.
    pub name: String,
    /// The concrete version.
    pub version: String,
    /// The text, unmodified.
    pub text: String,
    /// The label of the reference, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// The error of a fetch whose name, version or label the source does not hold: the reference's
/// `LugosError` coded `prompt_not_found`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromptNotFound {
    /// What was not found.
    pub message: String,
}

impl PromptNotFound {
    /// The reference's code, `prompt_not_found`.
    #[must_use]
    pub fn code(&self) -> &'static str {
        "prompt_not_found"
    }
}

impl fmt::Display for PromptNotFound {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code(), self.message)
    }
}

impl std::error::Error for PromptNotFound {}

/// A prompt source: it resolves a reference to a concrete version and its text. A missing name,
/// version or label fails with [`PromptNotFound`]; a version and a label together with a
/// `LugosError` coded `config_invalid`. A fetch is cancelled by dropping its future.
pub trait PromptSourceShape: Send + Sync {
    /// The prompt `reference` names.
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>>;
}

/// A prompt source held in memory; see [`memory_prompt_source`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MemoryPromptSource(Vec<PromptEntry>);

/// A prompt source held in memory, over `prompts`. A bare name resolves to the last entry listed
/// for it, a label to the last entry listing it.
#[must_use]
pub fn memory_prompt_source(prompts: Vec<PromptEntry>) -> MemoryPromptSource {
    MemoryPromptSource(prompts)
}

impl MemoryPromptSource {
    fn find(&self, reference: &PromptRef) -> Result<Prompt, BoxError> {
        if reference.version.is_some() && reference.label.is_some() {
            return Err(LugosError::config(
                "memory_prompt_source: version and label are exclusive",
            )
            .into());
        }
        let found = self.0.iter().rev().find(|entry| {
            entry.name == reference.name
                && reference.version.as_ref().is_none_or(|version| entry.version == *version)
                && reference.label.as_ref().is_none_or(|label| entry.labels.contains(label))
        });
        let Some(entry) = found else {
            let message = format!("memory_prompt_source: no {reference:?}");
            return Err(PromptNotFound { message }.into());
        };
        Ok(Prompt {
            name: entry.name.clone(),
            version: entry.version.clone(),
            text: entry.text.clone(),
            label: reference.label.clone(),
        })
    }
}

impl PromptSourceShape for MemoryPromptSource {
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>> {
        future::ready(self.find(reference)).boxed()
    }
}
