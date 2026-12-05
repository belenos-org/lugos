// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The retriever (ADR 0004, section 3). The mandatory filter fails closed: an empty one is
//! refused at construction or, when computed from a retrieval's context, fails the retrieval.

use crate::domain::filter::{Retrieval, check_mandatory, select};
use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    BoxError, EmbeddingPort, EmbeddingRequest, ErrorCode, Filter, LugosError, VectorPort,
    VectorQuery,
};
use std::sync::Arc;

/// A filter fixed when the retriever is created, or computed from each retrieval's context.
pub enum MandatoryFilter<C = ()> {
    /// The same clauses for every retrieval; the retriever keeps its own copy.
    Fixed(Filter),
    /// The clauses of a retrieval's context.
    Computed(Arc<dyn Fn(&C) -> Filter + Send + Sync>),
}

impl<C> MandatoryFilter<C> {
    /// A filter computed from each retrieval's context by `compute`.
    pub fn computed(compute: impl Fn(&C) -> Filter + Send + Sync + 'static) -> Self {
        Self::Computed(Arc::new(compute))
    }
}

impl<C> Clone for MandatoryFilter<C> {
    fn clone(&self) -> Self {
        match self {
            Self::Fixed(filter) => Self::Fixed(filter.clone()),
            Self::Computed(compute) => Self::Computed(Arc::clone(compute)),
        }
    }
}

/// The options of a retriever: start from [`RetrieverOptions::new`] and assign fields.
#[non_exhaustive]
pub struct RetrieverOptions<C = ()> {
    /// The embedding model, which embeds each query.
    pub embedder: Arc<dyn EmbeddingPort>,
    /// The vector store.
    pub vectors: Arc<dyn VectorPort>,
    /// The clauses every passage satisfies, whatever the caller or the model adds.
    pub mandatory_filter: MandatoryFilter<C>,
    /// The most passages a retrieval returns; positive.
    pub top_k: usize,
    /// The least similarity a passage has; none by default. Calibrate it for the embedding
    /// model on out-of-corpus questions.
    pub min_similarity: Option<f64>,
    /// The metadata keys copied to each passage's `source`; none by default.
    pub source_keys: Vec<String>,
}

impl<C> RetrieverOptions<C> {
    /// The options of a retriever with no threshold and no source key.
    pub fn new(
        embedder: Arc<dyn EmbeddingPort>,
        vectors: Arc<dyn VectorPort>,
        mandatory_filter: MandatoryFilter<C>,
        top_k: usize,
    ) -> Self {
        Self {
            embedder,
            vectors,
            mandatory_filter,
            top_k,
            min_similarity: None,
            source_keys: Vec::new(),
        }
    }
}

/// The options of one retrieval: start from `RetrieveOptions::default()` and assign fields.
#[non_exhaustive]
pub struct RetrieveOptions<C = ()> {
    /// Clauses added after the mandatory ones; none by default.
    pub filter: Filter,
    /// The caller's context, which a computed mandatory filter reads; none by default.
    pub context: Option<Arc<C>>,
}

impl<C> Default for RetrieveOptions<C> {
    fn default() -> Self {
        Self { filter: Vec::new(), context: None }
    }
}

/// A retriever, made by [`retriever`]. Clones share the same options.
pub struct Retriever<C = ()> {
    options: Arc<RetrieverOptions<C>>,
}

impl<C> Clone for Retriever<C> {
    fn clone(&self) -> Self {
        Self { options: Arc::clone(&self.options) }
    }
}

/// A retriever: it embeds the query, queries the vector store with the mandatory clauses followed
/// by the retrieval's own, checks every hit against them again and keeps the passages, best
/// first, equal similarities by id, at most `top_k`, then those at or above `min_similarity`.
///
/// # Errors
///
/// A `config_invalid` error for an empty fixed mandatory filter or clause, a `top_k` of 0, or a
/// `min_similarity` that is not finite.
pub fn retriever<C>(mut options: RetrieverOptions<C>) -> Result<Retriever<C>, LugosError> {
    if options.top_k < 1 {
        return Err(LugosError::config("topK must be a positive integer, not 0"));
    }
    if let Some(least) = options.min_similarity.filter(|least| !least.is_finite()) {
        return Err(LugosError::config(format!(
            "minSimilarity must be a finite number, not {}",
            if least.is_nan() {
                "NaN".to_owned()
            } else {
                format!("{}Infinity", if least < 0.0 { "-" } else { "" })
            }
        )));
    }
    if let MandatoryFilter::Fixed(filter) = options.mandatory_filter {
        options.mandatory_filter = MandatoryFilter::Fixed(check_mandatory(filter)?);
    }
    Ok(Retriever { options: Arc::new(options) })
}

impl<C: Send + Sync + 'static> Retriever<C> {
    /// Retrieves the passages for `query`.
    ///
    /// # Errors
    ///
    /// A `config_invalid` error when a computed mandatory filter has no context or returns an
    /// empty filter or clause (nothing is queried then), `embedding_invalid` when the embedder
    /// returns no embedding, and the errors of the embedder and the vector store.
    pub fn retrieve(
        &self,
        query: &str,
        options: RetrieveOptions<C>,
    ) -> BoxFuture<'static, Result<Retrieval, BoxError>> {
        let settings = Arc::clone(&self.options);
        let query = query.to_owned();
        async move {
            let mandatory = match (&settings.mandatory_filter, &options.context) {
                (MandatoryFilter::Fixed(filter), _) => filter.clone(),
                (MandatoryFilter::Computed(compute), Some(context)) => {
                    check_mandatory(compute(context))?
                }
                (MandatoryFilter::Computed(_), None) => {
                    return Err(LugosError::config(
                        "the mandatory filter function needs the run context",
                    )
                    .into());
                }
            };
            let filter: Filter = mandatory.into_iter().chain(options.filter).collect();
            let mut request = EmbeddingRequest::default();
            request.values = vec![query];
            let embedder = &settings.embedder;
            let Some(vector) = embedder.embed(request).await?.embeddings.into_iter().next() else {
                let message = format!("{} returned no embedding", embedder.id());
                return Err(LugosError::new(ErrorCode::EmbeddingInvalid, message).into());
            };
            let top_k = settings.top_k;
            let hits = settings
                .vectors
                .query(VectorQuery { vector, top_k, filter: filter.clone() })
                .await?;
            Ok(select(hits, &filter, top_k, settings.min_similarity, &settings.source_keys))
        }
        .boxed()
    }
}
