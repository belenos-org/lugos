// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The prompt source port (ADR 0015, sections 2 and 8). lugos ships no prompt store; the shapes
//! are those of `lugos-testing`'s `PromptSourceShape`, whose contract checks a source.

use futures::future::BoxFuture;
use lugos_core::BoxError;
use serde::{Deserialize, Serialize};

/// A prompt by name, and by an immutable `version` or a movable `label`, never both; with
/// neither, the source decides what the name resolves to.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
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

/// A resolved prompt: always a concrete immutable `version`, with the `label` it was resolved
/// through.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Prompt {
    /// The prompt's name.
    pub name: String,
    /// The concrete version.
    pub version: String,
    /// The text, unmodified: the application's own trusted text.
    pub text: String,
    /// The label of the reference, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// The caller's store of prompts. A missing name, version or label fails with
/// [`PromptNotFound`](crate::PromptNotFound); a reference with both a version and a label with a
/// `LugosError` coded `config_invalid`. A fetch is cancelled by dropping its future.
pub trait PromptSource: Send + Sync {
    /// The prompt `reference` names.
    fn get<'a>(&'a self, reference: &'a PromptRef) -> BoxFuture<'a, Result<Prompt, BoxError>>;
}
