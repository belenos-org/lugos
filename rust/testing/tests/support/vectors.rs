// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Vector ports that break one rule of the vector port contract each, around `memory_vector_port`,
//! as the reference's edits of it.

use super::yield_once;
use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{BoxError, VectorDocument, VectorHit, VectorPort, VectorQuery, matches_filter};
use lugos_testing::{MemoryVectorPort, memory_vector_port};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::Mutex;

/// The rule a planted vector port breaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Plant {
    /// Queries with the first clause only.
    FirstClause,
    /// Drops the keys whose value is `null` from each clause.
    DropsNulls,
    /// Deletes the document, yields, then stores the new chunks.
    DeletesThenInserts,
    /// Answers fingerprints from its own map, which `delete_document` never clears.
    KeepsFingerprints,
    /// Deletes nothing.
    DeletesNothing,
    /// Queries without the filter, cuts to `top_k`, then filters.
    FiltersAfterTopK,
    /// Merges the clauses into one object, so a later clause replaces an earlier key.
    MergesClauses,
    /// Stores the new chunks next to the old ones, yields, then prunes the old ones.
    UpsertsThenPrunes,
    /// Ignores `top_k`.
    Unbounded,
    /// Compares filter values with `==` on JSON values, so `1.0` does not match `1`.
    ComparesLoosely,
}

/// `memory_vector_port` with one rule broken.
pub struct Planted {
    inner: MemoryVectorPort,
    plant: Plant,
    prints: Mutex<HashMap<String, String>>,
    held: Mutex<HashMap<String, VectorDocument>>,
}

pub fn planted(plant: Plant) -> Planted {
    Planted { inner: memory_vector_port(), plant, prints: Mutex::default(), held: Mutex::default() }
}

fn merged(filter: &[Map<String, Value>]) -> Vec<Map<String, Value>> {
    let mut one = Map::new();
    for clause in filter {
        one.extend(clause.clone());
    }
    vec![one]
}

impl VectorPort for Planted {
    fn replace_document(&self, document: VectorDocument) -> BoxFuture<'_, Result<(), BoxError>> {
        async move {
            match self.plant {
                Plant::DeletesThenInserts => {
                    self.inner.delete_document(&document.document_id).await?;
                    yield_once().await;
                    self.inner.replace_document(document).await
                }
                Plant::UpsertsThenPrunes => {
                    let previous = self
                        .held
                        .lock()
                        .expect("unpoisoned")
                        .insert(document.document_id.clone(), document.clone());
                    let mut mixed = document.clone();
                    let kept = previous.map(|old| old.chunks).unwrap_or_default().into_iter();
                    let kept = kept.filter(|old| !document.chunks.iter().any(|c| c.id == old.id));
                    mixed.chunks = kept.chain(document.chunks.iter().cloned()).collect();
                    self.inner.replace_document(mixed).await?;
                    yield_once().await;
                    self.inner.replace_document(document).await
                }
                Plant::KeepsFingerprints => {
                    self.prints
                        .lock()
                        .expect("unpoisoned")
                        .insert(document.document_id.clone(), document.fingerprint.clone());
                    self.inner.replace_document(document).await
                }
                _ => self.inner.replace_document(document).await,
            }
        }
        .boxed()
    }

    fn fingerprint<'a>(
        &'a self,
        document_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<String>, BoxError>> {
        if self.plant == Plant::KeepsFingerprints {
            let found = self.prints.lock().expect("unpoisoned").get(document_id).cloned();
            return futures::future::ready(Ok(found)).boxed();
        }
        self.inner.fingerprint(document_id)
    }

    fn delete_document<'a>(&'a self, document_id: &'a str) -> BoxFuture<'a, Result<(), BoxError>> {
        if self.plant == Plant::DeletesNothing {
            return futures::future::ready(Ok(())).boxed();
        }
        self.inner.delete_document(document_id)
    }

    fn query(&self, mut query: VectorQuery) -> BoxFuture<'_, Result<Vec<VectorHit>, BoxError>> {
        async move {
            match self.plant {
                Plant::FirstClause => query.filter.truncate(1),
                Plant::DropsNulls => {
                    for clause in &mut query.filter {
                        clause.retain(|_, value| !value.is_null());
                    }
                }
                Plant::MergesClauses => query.filter = merged(&query.filter),
                Plant::Unbounded => query.top_k = 1_000,
                Plant::FiltersAfterTopK => {
                    let filter = std::mem::take(&mut query.filter);
                    let hits = self.inner.query(query).await?;
                    return Ok(hits
                        .into_iter()
                        .filter(|h| matches_filter(&h.metadata, &filter))
                        .collect());
                }
                Plant::ComparesLoosely => {
                    let (filter, top_k) = (std::mem::take(&mut query.filter), query.top_k);
                    query.top_k = usize::MAX;
                    let loosely = |hit: &VectorHit| {
                        filter.iter().all(|clause| {
                            clause.iter().all(|(key, value)| hit.metadata.get(key) == Some(value))
                        })
                    };
                    let hits = self.inner.query(query).await?.into_iter().filter(loosely);
                    return Ok(hits.take(top_k).collect());
                }
                _ => {}
            }
            self.inner.query(query).await
        }
        .boxed()
    }
}
