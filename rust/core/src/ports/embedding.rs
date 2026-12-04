// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The embedding model port.

use super::BoxError;
use futures::future::BoxFuture;

/// What one embedding call sends: start from `EmbeddingRequest::default()` and assign fields.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
#[non_exhaustive]
pub struct EmbeddingRequest {
    /// The texts to embed.
    pub values: Vec<String>,
    /// The dimensions asked for, when the model supports a choice.
    pub dimensions: Option<u64>,
}

/// One embedding per value, in input order.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct EmbeddingResponse {
    /// The embeddings.
    pub embeddings: Vec<Vec<f64>>,
    /// The input tokens the provider reported.
    pub input_tokens: Option<u64>,
}

/// An embedding model, implemented by an adapter.
pub trait EmbeddingPort: Send + Sync {
    /// The model's id.
    fn id(&self) -> &str;

    /// Embeds the request's values.
    fn embed(
        &self,
        request: EmbeddingRequest,
    ) -> BoxFuture<'_, Result<EmbeddingResponse, BoxError>>;
}
