// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Retrieval that cannot leave its boundaries (ADR 0004, section 3): the mandatory filter is
//! checked when it is set, concatenated with other clauses, never merged, and checked again on
//! every hit, so that an adapter that ignores filters still cannot leak a passage.

use lugos_core::{Filter, FilterClause, LugosError, VectorHit, matches_filter};
use serde::Serialize;
use serde_json::{Map, Value};
use std::cmp::Ordering;

/// A retrieved passage: the citation shape that scorers read from `tool.result` events.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    /// The chunk's id.
    pub id: String,
    /// Its document's id.
    pub document_id: String,
    /// Its text.
    pub content: String,
    /// How similar it is to the query.
    pub similarity: f64,
    /// The metadata the caller chose to expose, through the retriever's `source_keys`.
    pub source: Map<String, Value>,
}

/// The result of retrieval: it abstains exactly when no passage remains.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Retrieval {
    /// Whether no passage remains.
    pub abstain: bool,
    /// The passages, best first.
    pub passages: Vec<Passage>,
}

/// The mandatory filter checked: a `config_invalid` error when it or one of its clauses is empty.
pub(crate) fn check_mandatory(filter: Filter) -> Result<Filter, LugosError> {
    if filter.is_empty() || filter.iter().any(Map::is_empty) {
        return Err(LugosError::config(
            "a mandatory filter needs at least one clause, and each clause at least one key",
        ));
    }
    Ok(filter)
}

/// The passages among `hits`: those whose metadata satisfies `filter`, by similarity descending
/// and equal similarities by `id` (UTF-16 code units), at most `top_k`, then those at or above
/// `min_similarity`, each with the keys of `source_keys` its metadata has.
pub(crate) fn select(
    mut hits: Vec<VectorHit>,
    filter: &[FilterClause],
    top_k: usize,
    min_similarity: Option<f64>,
    source_keys: &[String],
) -> Retrieval {
    hits.retain(|hit| matches_filter(&hit.metadata, filter));
    hits.sort_by(|a, b| {
        let by_similarity = b.similarity.partial_cmp(&a.similarity).unwrap_or(Ordering::Equal);
        by_similarity.then_with(|| a.id.encode_utf16().cmp(b.id.encode_utf16()))
    });
    hits.truncate(top_k);
    hits.retain(|hit| min_similarity.is_none_or(|least| hit.similarity >= least));
    let passages: Vec<Passage> = hits
        .into_iter()
        .map(|hit| Passage {
            source: source_keys
                .iter()
                .filter_map(|key| Some((key.clone(), hit.metadata.get(key)?.clone())))
                .collect(),
            id: hit.id,
            document_id: hit.document_id,
            content: hit.content,
            similarity: hit.similarity,
        })
        .collect();
    Retrieval { abstain: passages.is_empty(), passages }
}
